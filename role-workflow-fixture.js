/* Local-only synthetic Sheet transport for the workflow preview. */
(function (root) {
  "use strict";

  const sheetId = "job-bored-workflow-preview-v1";
  const key = "jobBored:fixtureSheet:" + sheetId;
  const gridIds = { Pipeline: 100, Blacklist: 101, DiscoveryRuns: 102 };

  function enabled() {
    return root.COMMAND_CENTER_CONFIG?.roleWorkflowFixture === true && root.JBRoleWorkflow?.enabled();
  }

  function fixtureRole(id, title, company, stage, fit, extras = {}) {
    const day = new Date().toISOString().slice(0, 10);
    const row = Array(26).fill("");
    Object.assign(row, { 0: day, 1: title, 2: company, 3: "Remote · United States",
      4: "https://example.invalid/jobs/" + id, 5: "Preview board", 6: extras.salary || "",
      7: String(fit), 8: "High", 12: stage, 13: extras.applied ? day : "",
      14: extras.note || "", 15: extras.applied ? day : "", 25: "remote" });
    return row;
  }

  function initial() {
    return {
      tabs: {
        Pipeline: [
          ["Date Found", "Title", "Company", "Location", "Link", "Source", "Salary", "Fit Score",
            "Priority", "Tags", "Fit Assessment", "Contact", "Status", "Applied Date", "Notes",
            "Follow-Up Date", "Talking Points", "Last Heard From", "Response", "Logo URL", "Match Score",
            "Favorite", "Dismissed At", "Approval Status", "Edit Lock", "Work Mode"],
          fixtureRole("preview-growth-analyst", "Growth Analyst", "Northwind Studio", "New", 9.1,
            { salary: "$55–$70/hour" }),
          fixtureRole("preview-revenue-operations", "Revenue Operations Lead", "Cedar Relay", "New", 8.4),
          fixtureRole("preview-market-operations", "Market Operations Manager", "Harbor Array", "Researching", 7.7),
          fixtureRole("preview-customer-analytics", "Customer Analytics Lead", "Fieldroom", "Applied", 8.1,
            { applied: true, note: "Follow up on the analytics lead application." }),
        ],
        Blacklist: [["Url", "Dismissed At", "Title", "Company", "Reason", "Provider ID"]],
        DiscoveryRuns: [],
      },
      metadata: [],
      nextMetadataId: 1,
    };
  }

  function read() {
    const raw = root.localStorage.getItem(key);
    const state = raw ? JSON.parse(raw) : initial();
    const roles = root.COMMAND_CENTER_CONFIG?.roleWorkflowPreviewRoles;
    if (!enabled() || !Array.isArray(roles) || !roles.length) return state;

    const pipeline = state.tabs.Pipeline;
    const identity = (link) => root.JBRoleWorkflow.roleIdFor({ link });
    const existing = new Set(pipeline.slice(1).map((row) => identity(row[4])));
    for (const role of roles) {
      if (typeof role?.url !== "string" || typeof role.title !== "string" || !role.title.trim() ||
          typeof role.company !== "string" || !role.company.trim()) continue;
      const roleId = identity(role.url);
      if (!roleId || existing.has(roleId)) continue;
      const row = Array(pipeline[0].length).fill("");
      Object.assign(row, {
        0: new Date().toISOString().slice(0, 10), 1: role.title, 2: role.company, 3: role.location || "",
        4: role.url, 5: "Local preview", 12: role.stage || "New", 25: role.workMode || "",
      });
      pipeline.push(row);
      existing.add(roleId);
    }
    return state;
  }

  function save(state) {
    root.localStorage.setItem(key, JSON.stringify(state));
  }

  function rows(tab) {
    return read().tabs[tab] || [];
  }

  function response(status, body) {
    return Promise.resolve({ status, ok: status >= 200 && status < 300, json: async () => body });
  }

  function columnIndex(letters) {
    return [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  }

  function coordinates(range) {
    const match = /^(\w+)!([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/.exec(range);
    if (!match || !Object.prototype.hasOwnProperty.call(gridIds, match[1])) return null;
    return {
      tab: match[1],
      firstCol: columnIndex(match[2]),
      lastCol: columnIndex(match[4] || match[2]),
      firstRow: match[3] ? Number(match[3]) - 1 : 0,
      lastRow: match[5] ? Number(match[5]) : match[3] && !match[4] ? Number(match[3]) : Infinity,
    };
  }

  function valuesAt(state, range) {
    const cell = coordinates(range);
    if (!cell) return [];
    return state.tabs[cell.tab].slice(cell.firstRow, cell.lastRow)
      .map((row) => row.slice(cell.firstCol, cell.lastCol + 1));
  }

  function put(state, range, values) {
    const cell = coordinates(range);
    if (!cell) throw new Error("Unsupported fixture range.");
    const tab = state.tabs[cell.tab];
    values.forEach((updatedRow, offset) => {
      const existing = tab[cell.firstRow + offset] || (tab[cell.firstRow + offset] = []);
      // Like Google, a null cell is skipped and an empty string clears one.
      updatedRow.forEach((value, column) => {
        if (value !== null && value !== undefined) existing[cell.firstCol + column] = value;
      });
    });
  }

  function tabForGrid(id) {
    return Object.keys(gridIds).find((tab) => gridIds[tab] === id);
  }

  function matchesMetadata(item, filter = {}) {
    return Object.entries(filter).every(([field, value]) => item[field] === value);
  }

  function cellValue(value) {
    if (!value.userEnteredValue) return "";
    const entered = value.userEnteredValue;
    if (typeof entered.numberValue === "number" && value.userEnteredFormat?.numberFormat?.type === "DATE") {
      return new Date((entered.numberValue - 25569) * 86400000).toISOString().slice(0, 10);
    }
    return entered.stringValue ?? entered.numberValue ?? entered.boolValue ?? "";
  }

  function batch(state, requests) {
    for (const request of requests) {
      if (request.updateCells) {
        const { start, rows: updateRows } = request.updateCells;
        const tab = tabForGrid(start.sheetId);
        if (!tab) throw new Error("Unknown local fixture tab.");
        updateRows.forEach((row, offset) => {
          const index = start.rowIndex + offset;
          const existing = state.tabs[tab][index] || (state.tabs[tab][index] = []);
          row.values.forEach((cell, index) => { existing[start.columnIndex + index] = cellValue(cell); });
        });
      } else if (request.createDeveloperMetadata) {
        state.metadata.push({ ...request.createDeveloperMetadata.developerMetadata, metadataId: state.nextMetadataId++ });
      } else if (request.appendCells) {
        const { sheetId, rows } = request.appendCells;
        const tab = tabForGrid(sheetId);
        if (!tab) throw new Error("Unknown local fixture tab.");
        state.tabs[tab].push(...rows.map((row) => row.values.map(cellValue)));
      } else if (request.deleteDeveloperMetadata) {
        const filter = request.deleteDeveloperMetadata.dataFilter.developerMetadataLookup;
        state.metadata = state.metadata.filter((item) => !matchesMetadata(item, filter));
      } else if (request.deleteDimension) {
        const range = request.deleteDimension.range;
        const tab = tabForGrid(range.sheetId);
        if (tab !== "Blacklist" || range.dimension !== "ROWS") throw new Error("Unsupported fixture delete.");
        state.tabs[tab].splice(range.startIndex, range.endIndex - range.startIndex);
      } else {
        throw new Error("Unsupported fixture batch request.");
      }
    }
    save(state);
  }

  /* The reply of a :batchUpdate with includeSpreadsheetInResponse: the
     requested responseRanges as grid data, as Google returns them. */
  function spreadsheetAfter(state, body) {
    const sheets = Object.entries(gridIds).map(([title, sheetId]) => ({ properties: { title, sheetId } }));
    if (!body.responseIncludeGridData) return { sheets };
    for (const range of body.responseRanges || []) {
      const cell = coordinates(range);
      if (!cell) continue;
      const sheet = sheets.find((item) => item.properties.title === cell.tab);
      (sheet.data || (sheet.data = [])).push({
        startRow: cell.firstRow,
        rowData: valuesAt(state, range).map((row) => ({
          values: row.map((value) => ({ formattedValue: value == null ? "" : String(value) })),
        })),
      });
    }
    return { sheets };
  }

  async function fetch(urlString, options = {}) {
    const url = new URL(urlString);
    const prefix = "/v4/spreadsheets/" + sheetId;
    if (!enabled() || url.origin !== "https://sheets.googleapis.com" || !url.pathname.startsWith(prefix)) {
      return response(403, { error: { message: "This preview only uses the local fixture Sheet." } });
    }
    const path = url.pathname.slice(prefix.length);
    const state = read();
    const body = options.body ? JSON.parse(options.body) : {};
    try {
      if (path === "") {
        return response(200, { sheets: Object.entries(gridIds)
          .map(([title, sheetId]) => ({ properties: { title, sheetId } })) });
      }
      if (path === "/values:batchGet") {
        return response(200, { valueRanges: url.searchParams.getAll("ranges").map((range) =>
          ({ range, values: valuesAt(state, range) })) });
      }
      if (path === "/developerMetadata:search") {
        return response(200, { matchedDeveloperMetadata: state.metadata
          .filter((item) => body.dataFilters.some((filter) => matchesMetadata(item, filter.developerMetadataLookup)))
          .map((developerMetadata) => ({ developerMetadata })) });
      }
      if (path === ":batchUpdate") {
        batch(state, body.requests);
        return response(200, body.includeSpreadsheetInResponse ? { updatedSpreadsheet: spreadsheetAfter(state, body) } : {});
      }
      if (path === "/values:batchUpdate") {
        body.data.forEach((cell) => put(state, cell.range, cell.values));
        save(state);
        return response(200, body.includeValuesInResponse ? { responses: body.data.map((cell) => ({
          updatedRange: cell.range, updatedData: { range: cell.range, values: valuesAt(state, cell.range) },
        })) } : {});
      }
      if (path.startsWith("/values/")) {
        const append = path.endsWith(":append");
        const range = decodeURIComponent(path.slice(8, append ? -7 : undefined));
        if (append) {
          const cell = coordinates(range);
          if (!cell) throw new Error("Unsupported fixture range.");
          const first = state.tabs[cell.tab].length + 1;
          state.tabs[cell.tab].push(...body.values);
          save(state);
          return response(200, { updates: { updatedRange: cell.tab + "!A" + first } });
        }
        if (options.method === "PUT") {
          put(state, range, body.values);
          save(state);
          return response(200, url.searchParams.get("includeValuesInResponse") === "true"
            ? { updatedRange: range, updatedData: { range, values: valuesAt(state, range) } } : {});
        }
        return response(200, { values: valuesAt(state, range) });
      }
      return response(404, { error: { message: "Unknown fixture Sheet endpoint." } });
    } catch (error) {
      return response(400, { error: { message: error.message } });
    }
  }

  function displayLink(value) {
    try {
      const url = new URL(value);
      if (url.origin !== "https://example.invalid") return url.href;
      if (url.pathname === "/jobs/preview-growth-analyst") return "/assets/workflow-demo/posting.html";
      if (url.pathname === "/jobs/preview-growth-analyst/applications/new") return "/assets/workflow-demo/application.html";
      return extraPostingLink(url.pathname);
    } catch (_) {}
    return "";
  }

  function extraPostingLink(pathname) {
    const slug = /^\/jobs\/preview-(market-operations|revenue-operations|customer-analytics)$/.exec(pathname)?.[1];
    return slug ? "/assets/workflow-demo/" + slug + ".html" : "";
  }

  function samplePostingLink(value) {
    try {
      const url = new URL(value);
      return enabled() && url.origin === "https://example.invalid" ? extraPostingLink(url.pathname) : "";
    } catch (_) {
      return "";
    }
  }

  async function readSamplePosting(sourceUrl) {
    const page = samplePostingLink(sourceUrl);
    if (!page) throw new Error("There’s no sample posting for this role.");
    const result = await root.fetch(page);
    if (!result.ok) throw new Error("The sample posting couldn’t be loaded. Try again.");
    const source = new root.DOMParser().parseFromString(await result.text(), "text/html");
    const description = Array.from(source.querySelectorAll("#job-description :is(h2, p, li)"), (item) =>
      (item.tagName === "LI" ? "- " : "") + item.textContent.trim()).join("\n\n");
    if (!description) throw new Error("The sample page has no posting text.");
    return { description, sourceUrl };
  }

  root.JBRoleWorkflowFixture = { enabled, sheetId, rows, fetch, displayLink, samplePostingLink, readSamplePosting };
})(window);
