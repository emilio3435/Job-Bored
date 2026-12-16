import { basename, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createWorkflowService, ensureWorkflowDirectory } from "./workflow-service.mjs";
import { WORKFLOW_CONTRACT, hashValue } from "./workflow-state.mjs";
import { workflowError } from "./workflow-store.mjs";
import { fetchWorkflowPreview } from "./workflow-preview-fixture.mjs";
import { buildRoleDossier } from "./role-dossier.mjs";
import {
  composeWorkflowHandoff, inspectWorkflowForm, validateWorkflowApproval, validateWorkflowReceipt,
} from "./workflow-applying.mjs";
import { loadWorkflowEvidence } from "./workflow-office-evidence.mjs";
import { refusedRemotePage, registerAutopilotApi } from "./autopilot-api.mjs";

/** @typedef {import("./workflow-types.d.mts").WorkflowOperations} WorkflowOperations */
/** @typedef {import("./workflow-types.d.mts").WorkflowAction} WorkflowAction */
/** @typedef {import("./workflow-types.d.mts").WorkflowError} WorkflowError */
/** @typedef {import("express").Request} Request */
/** @typedef {import("express").Response} Response */

const PATH = "/api/workflow";
/** @type {Record<string,string>} */
const CONTENT_TYPES = {
  html: "text/html; charset=utf-8", pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

/** @param {NodeJS.ProcessEnv} env */
function approvedSourcePaths(env) {
  const profile = join(env.JOBBORED_HOME || join(homedir(), ".jobbored"), "profile");
  return {
    contentPath: env.JOBBORED_EDITORIAL_CONTENT_PATH || join(profile, "editorial-content.json"),
    ledgerPath: env.JOBBORED_EDITORIAL_LEDGER_PATH || join(profile, "editorial-claims.json"),
    stylePath: env.JOBBORED_EDITORIAL_STYLE_PATH || join(profile, "JobBored-Office-V3-Style.md"),
    legacyVoicePath: join(profile, "voice.md"),
  };
}

/** @param {string} directory @param {WorkflowAction} action @param {ReturnType<typeof approvedSourcePaths>} sources */
async function pinDraftSources(directory, action, sources) {
  const key = hashValue(`${action.sheetId}\0${action.roleId}\0${action.actionId}`);
  const base = join(directory, "snapshots", key);
  const legacy = action.input.style === "legacy";
  const entries = Object.entries(sources).filter(([kind]) => {
    if (kind === "stylePath") return !legacy;
    if (kind === "legacyVoicePath") return legacy;
    return true;
  });
  try {
    const pinned = await Promise.all(entries.map(async ([kind, source]) => {
      const content = await readFile(source).catch((error) => {
        if (kind === "legacyVoicePath" && error.code === "ENOENT") return null;
        throw error;
      });
      if (!content) return null;
      if (content.length > 2_000_000) throw new Error("source too large");
      const parent = join(base, kind, hashValue(content));
      await mkdir(parent, { recursive: true, mode: 0o700 });
      const snapshot = join(parent, basename(source));
      try {
        await writeFile(snapshot, content, { flag: "wx", mode: 0o600 });
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
      }
      return /** @type {const} */ ([kind, snapshot]);
    }));
    return Object.fromEntries(pinned.filter((source) => source !== null));
  } catch {
    throw workflowError("approved_evidence_missing", "Check the approved résumé, claim ledger, and selected style before starting a draft.", 422);
  }
}

/** Action ids the unattended run builds (`ap.<runId>.<key>.<step>`, server/autopilot-plan.mjs). @param {unknown} actionId */
export const isUnattendedAction = (actionId) => typeof actionId === "string" && actionId.startsWith("ap.");

/** @param {unknown} error */
function normalizeKnownError(error) {
  const known = /** @type {{code?:string,statusCode?:number,message?:string}|null} */ (error);
  if (known?.code && known.message && known.statusCode && known.statusCode >= 400 && known.statusCode < 500) {
    return workflowError(known.code, known.message, known.statusCode);
  }
  return error;
}

/** @param {{env:NodeJS.ProcessEnv,preview:boolean}} options @returns {Promise<WorkflowOperations>} */
async function createOperations({ env, preview }) {
  const sources = approvedSourcePaths(env);
  const profilePath = preview ? env.JOBBORED_PREVIEW_ROLE_PROFILES_PATH : undefined;
  const roleProfiles = profilePath ? JSON.parse(await readFile(profilePath, "utf8")) : {};
  const personalSources = new Map(Object.entries(roleProfiles).map(([roleId, profile]) => {
    const { contentPath, ledgerPath, stylePath } = /** @type {ReturnType<typeof approvedSourcePaths>} */ (profile);
    if (!roleId.startsWith("posting:") || ![contentPath, ledgerPath, stylePath].every((path) => typeof path === "string" && isAbsolute(path))) {
      throw workflowError("workflow_configuration", "Each local role profile needs an opportunity ID and absolute paths for the résumé, ledger, and style guide.", 503);
    }
    return [roleId, { ...sources, contentPath, ledgerPath, stylePath }];
  }));
  /** @param {string} roleId */
  const sourcesFor = (roleId) => personalSources.get(roleId) ?? sources;
  const fetchImpl = preview ? fetchWorkflowPreview : undefined;
  return {
    async research(args) {
      const approved = await loadWorkflowEvidence(sourcesFor(args.role.id)).catch(() => null);
      const evidence = approved ? { revision: approved.version, filename: approved.filename, claims: approved.claims } : {};
      const { title, company, url, requisition, audience } = args.role;
      return buildRoleDossier({ ...args, role: { title, company, url, requisition, audience }, evidence, fetchImpl });
    },
    pinDraft({ action, directory }) {
      return pinDraftSources(directory, action, sourcesFor(action.roleId));
    },
    async draft({ workDir, version, pinned, actionId, ...args }) {
      const manifest = join(workDir, "Packet.json");
      try {
        return JSON.parse(await readFile(manifest, "utf8"));
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      }
      await rm(workDir, { recursive: true, force: true });
      await mkdir(workDir, { recursive: true, mode: 0o700 });
      try {
        const [{ prepareWorkflowDraft }, { renderWorkflowPacket }] = await Promise.all([
          import("./workflow-office.mjs"), import("./workflow-editorial-packet.mjs"),
        ]);
        if (!args.dossier) throw workflowError("workflow_dossier_needed", "Finish the role dossier before drafting.");
        const input = { ...args.input, office: pinned ?? sourcesFor(args.role.id), packetVersion: version };
        /* The preview stays offline: only a live draft reads or looks up employer logos. A draft the
           unattended run asked for uses only logos already saved on this Mac (safe default S-6): a zero
           lookup budget makes loadEmployerMarks read its cache and never start the resolver, so the
           owner's target list is not sent to logo services each night. */
        const unattended = isUnattendedAction(actionId);
        const loadMarks = preview ? undefined : async (/** @type {string[]} */ names) => (await import("./brand-logos.mjs"))
          .loadEmployerMarks(names, unattended ? { budgetMs: 0 } : {});
        const packet = await prepareWorkflowDraft({ ...args, dossier: args.dossier, input, workDir, version, renderPacket: renderWorkflowPacket, loadMarks });
        args.signal.throwIfAborted();
        const output = { ...packet, version, _sources: input.office, files: packet.files.map((file) => ({ ...file, sha256: file.sha256 ?? "" })) };
        await writeFile(`${manifest}.tmp`, JSON.stringify(output), { mode: 0o600 });
        await rename(`${manifest}.tmp`, manifest);
        return output;
      } catch (error) {
        throw normalizeKnownError(error);
      }
    },
    form: (args) => inspectWorkflowForm({ ...args, dossier: args.dossier ?? undefined, fetchImpl }),
    async audit(args) {
      try {
        const { auditWorkflowPacket } = await import("./workflow-office.mjs");
        if (!args.workDir || !args.dossier) return { status: "waiting-for-draft" };
        const office = sourcesFor(args.role.id);
        return await auditWorkflowPacket({ ...args, dossier: args.dossier, workDir: args.workDir, office: args.packet?._sources ?? office, activeOffice: office });
      } catch (error) {
        throw normalizeKnownError(error);
      }
    },
    async activeEvidenceVersion(scope) {
      return (await loadWorkflowEvidence(sourcesFor(scope.roleId)).catch(() => null))?.version ?? null;
    },
    composeHandoff: ({ dossier, packet, form, audit, ...args }) => composeWorkflowHandoff({
      ...args, dossier: dossier ?? undefined, packet: packet ?? undefined,
      form: form ?? undefined, audit: audit ?? undefined,
    }),
    validateApproval: ({ handoff, ...args }) => validateWorkflowApproval({ ...args, handoff: handoff ?? undefined }),
    validateReceipt({ handoff, approval, ...args }) {
      const result = validateWorkflowReceipt({ ...args, handoff: handoff ?? undefined, approval: approval ?? undefined });
      if (!result.receipt) return { ok: false, code: result.code, detail: result.detail };
      if (!result.receipt.destination) return { ok: false, code: "unconfirmed_submission", detail: "Verify the submission destination." };
      return { ok: true, receipt: { ...result.receipt, destination: result.receipt.destination } };
    },
  };
}

/**
 * Mount only on an explicitly enabled loopback API. The preview uses its own runtime directory and offline employer responses.
 * @param {Pick<import("express").Application,"get"|"post"|"put">} app
 * @param {{env?:NodeJS.ProcessEnv,host:string,port:number,operations?:WorkflowOperations,autopilot?:{clock?:()=>Date,intervalMs?:number,tickMs?:number,log?:(line:string)=>void,probePdf?:import("./autopilot.mjs").PdfProbe}}} options
 */
export async function registerWorkflowApi(app, { env = process.env, host, port, operations, autopilot: autopilotOptions = {} }) {
  if (env.JOBBORED_WORKFLOW !== "1") return null;
  const directory = env.JOBBORED_WORKFLOW_DIR;
  if (!["127.0.0.1", "localhost", "::1"].includes(host) || !directory || !isAbsolute(directory)) {
    throw workflowError("workflow_configuration", "Use a loopback API and an explicit absolute directory for workflow state.", 503);
  }
  const preview = env.JOBBORED_PREVIEW === "1";
  const instance = preview ? env.JOBBORED_PREVIEW_INSTANCE : undefined;
  const apiHost = host === "::1" ? "[::1]" : host;
  const stateDirectory = await ensureWorkflowDirectory(directory);
  const service = createWorkflowService({
    directory: stateDirectory, operations: operations ?? await createOperations({ env, preview }),
    apiBase: `http://${apiHost}:${port}`,
  });

  /** @param {(req:Request,res:Response)=>unknown} handler @returns {import("express").RequestHandler} */
  const route = (handler) => async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await handler(req, res);
    } catch (error) {
      const known = /** @type {WorkflowError | null} */ (error);
      if (!known?.workflowError) return next(error);
      res.status(known.status).json({ error: known.message, code: known.code });
    }
  };
  app.get(`${PATH}/health`, route((_req, res) => res.json({
    ok: true, workflow: WORKFLOW_CONTRACT, ...(instance ? { previewInstance: instance } : {}),
  })));
  app.get(`${PATH}/roles`, route((req, res) => res.json({ roles: service.list(req.query.sheetId) })));
  app.get(`${PATH}/roles/:roleId`, route((req, res) => res.json({ role: service.get(req.query.sheetId, req.params.roleId) })));
  app.post(`${PATH}/actions`, route(async (req, res) => res.json(await service.act(req.body))));
  app.put(`${PATH}/preferences`, route((req, res) => {
    if (refusedRemotePage(req, res, "Only JobBored on this Mac can change your template.")) return;
    const body = /** @type {Record<string, unknown>} */ (req.body ?? {});
    res.json(service.setTemplate(body.template, body.chosenAt));
  }));
  app.get(`${PATH}/roles/:roleId/files/:version/:fileId`, route(async (req, res) => {
    const { roleId, version, fileId } = req.params;
    const file = await service.file(req.query.sheetId, roleId, version, fileId);
    res.setHeader("Content-Type", CONTENT_TYPES[file.format]);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (file.format === "html") {
      res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox");
    }
    if (file.format === "docx" || req.query.download === "1") res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
    res.end(file.bytes);
  }));
  /* The inbox and the unattended run live inside the workflow's mount: same loopback rule, same state folder,
     and they close with it (server/index.mjs closes only what this returns). */
  const inbox = registerAutopilotApi(app, { env, service, directory: stateDirectory, ...autopilotOptions });
  return {
    ...service,
    autopilot: inbox.autopilot,
    close() {
      inbox.close();
      service.close();
    },
  };
}
