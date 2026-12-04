import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export async function downloadWindowsReleaseArtifact(env, request = fetch, wait = delay) {
  const { ARTIFACT_ID, ARTIFACT_SHA256, GITHUB_API_URL, GITHUB_REPOSITORY, GH_TOKEN } = env;
  if (!/^\d+$/.test(ARTIFACT_ID) || !/^[a-f\d]{64}$/i.test(ARTIFACT_SHA256) || !GH_TOKEN) {
    throw new Error("Missing artifact ID, upload digest or Actions token.");
  }
  const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/artifacts/${ARTIFACT_ID}/zip`;
  for (let attempt = 1; ; attempt++) {
    const response = await request(url, {
      headers: { Authorization: `Bearer ${GH_TOKEN}` },
      signal: AbortSignal.timeout(120_000),
    });
    if (response.status === 404 && attempt < 5) {
      await response.body?.cancel();
      const seconds = 2 ** attempt;
      console.warn(`Artifact ${ARTIFACT_ID} not found (attempt ${attempt}/5). Retrying in ${seconds}s.`);
      await wait(seconds * 1000);
      continue;
    }
    if (!response.ok) throw new Error(`Artifact ${ARTIFACT_ID} download failed (HTTP ${response.status}).`);
    const archive = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(archive).digest("hex") !== ARTIFACT_SHA256.toLowerCase()) {
      throw new Error(`Artifact ${ARTIFACT_ID} does not match the uploaded archive SHA-256.`);
    }
    return archive;
  }
}

if (import.meta.main) {
  await writeFile(process.argv[2], await downloadWindowsReleaseArtifact(process.env), { flag: "wx" });
}
