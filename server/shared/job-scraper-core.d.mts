export type ScrapeJobPostingOptions = {
  fetchImpl?: typeof globalThis.fetch;
  serpApiKey?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  title?: string;
  company?: string;
  /** Limit extraction to the requested job detail page and its public ATS feed. */
  directSource?: boolean;
  /** Abort the caller's request when it is no longer current. */
  signal?: AbortSignal;
};

export type ScrapeJobPostingResult = {
  url: string;
  sourceUrl?: string;
  title: string | null;
  company?: string;
  location?: string;
  postedAt: string;
  closesAt: string;
  postingSalary: string;
  employmentType?: string;
  remoteLocation?: string;
  requisition?: string;
  description: string;
  requirements: string[];
  skills: string[];
  source: string;
  method: string;
  scraping: Record<string, unknown>;
  warnings: string[];
  /** E3: "exact" (id/URL match) or "title_company" (sibling). SerpApi lane only. */
  matchKind?: "exact" | "title_company";
  /** E3: 0-1 text-match confidence for the SerpApi pick. */
  confidence?: number;
  /** E3: ISO timestamp of the SerpApi fetch. */
  fetchedAt?: string;
};

export type ScrapeFallbackDiagnostics = {
  attempted: boolean;
  reason: string;
};

export type ScrapeFailureBody = {
  error: string;
  code: string;
  detail: string;
  nextStep: string;
  retryable: boolean;
  sourceHost?: string;
  upstreamStatus?: number;
  fallback?: ScrapeFallbackDiagnostics;
};

export class ScrapeJobError extends Error {
  code: string;
  userMessage: string;
  statusCode: number;
  detail: string;
  nextStep: string;
  retryable: boolean;
  sourceHost: string;
  upstreamStatus: number | null;
  fallback: ScrapeFallbackDiagnostics | null;
  constructor(
    message: string,
    fields: {
      code: string;
      statusCode: number;
      detail: string;
      nextStep: string;
      userMessage?: string;
      retryable?: boolean;
      sourceHost?: string;
      upstreamStatus?: number | null;
      fallback?: ScrapeFallbackDiagnostics | null;
    },
  );
}

export function toScrapeFailureResponse(
  error: unknown,
  url: string,
): { status: number; body: ScrapeFailureBody };

export function scrapeJobPosting(
  url: string,
  options?: ScrapeJobPostingOptions,
): Promise<ScrapeJobPostingResult>;
