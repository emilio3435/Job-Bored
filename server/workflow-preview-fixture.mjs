const ORIGIN = "https://example.invalid";
const JOB = "/jobs/preview-growth-analyst";
const APPLY = `${JOB}/applications/new`;
const title = "Growth Analyst";
const company = "Northwind Studio";
const description = `
  <h2>The role</h2><p>Northwind Studio is hiring a Growth Analyst to make weekly campaign results easier to explain to the wider team. This fully remote US contract runs Monday to Friday and pays $55 to $70 per hour.</p>
  <h2>Requirements</h2><ul><li>Build weekly campaign attribution and reporting for a growth team.</li><li>Review paid search campaigns and explain conversion trends.</li><li>Extend Google Sheets automation and reconcile weekly reporting data.</li><li>Own Looker access governance across several teams.</li></ul>
  <h2>Preferred qualifications</h2><ul><li>Experience in customer acquisition reporting.</li></ul>`;
const schema = {
  "@context": "https://schema.org", "@type": "JobPosting", title,
  hiringOrganization: { "@type": "Organization", name: company },
  description, employmentType: "CONTRACTOR", jobLocationType: "TELECOMMUTE",
  datePosted: "2026-12-01", validThrough: "2099-12-31", url: ORIGIN + JOB,
};
const posting = `<!doctype html><title>${title} – ${company}</title><h1>${title}</h1><p>${company}</p>
  <script type="application/ld+json">${JSON.stringify(schema)}</script>
  <main id="job-description">${description}</main><a href="${APPLY}">Apply</a>`;
const form = `<!doctype html><title>Apply for ${title} – ${company}</title><h1>${title} application</h1><p>${company}</p>
  <form id="job-application" action="${JOB}/applications" method="post" enctype="multipart/form-data">
  <label for="name">Full name</label><input id="name" name="name" autocomplete="name" required>
  <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
  <label for="resume">Upload résumé</label><input id="resume" name="resume" type="file" accept=".docx,.pdf" required>
  <label for="letter">Cover letter</label><input id="letter" name="letter" type="file" accept=".pdf">
  <label for="example">Describe a reporting workflow you improved.</label><textarea id="example" name="example" maxlength="600"></textarea>
  <button type="submit">Submit application</button></form>`;

/**
 * Preview facts and forms are fully synthetic. The fallback is an in-memory 404 for every other URL.
 * @param {Parameters<typeof fetch>[0]} input
 * @param {Parameters<typeof fetch>[1]} [init]
 */
export async function fetchWorkflowPreview(input, init) {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  init?.signal?.throwIfAborted();
  const wanted = url.origin === ORIGIN && (!init?.method || init.method === "GET");
  const html = wanted ? ({ [JOB]: posting, [APPLY]: form })[url.pathname] : undefined;
  return new Response(html || "No posting exists at this preview address.", {
    status: html ? 200 : 404, headers: { "content-type": "text/html; charset=utf-8" },
  });
}
