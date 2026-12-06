const stableTag = /^v\d+\.\d+\.\d+$/;
const sha256 = /^[a-f0-9]{64}$/;
const productCode = /^\{[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\}$/i;
const publishedTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function windowsDownloads(msiSources, upgradeSource) {
  if (!msiSources || typeof msiSources !== "object" || Array.isArray(msiSources) ||
      !Object.keys(msiSources).length) {
    throw new Error("The Windows MSI migration manifest is missing or empty.");
  }
  const downloads = [];
  for (const [tag, source] of Object.entries(msiSources)) {
    if (!stableTag.test(tag) || source?.asset !== `Filament-Manager_${tag.slice(1)}_x64_en-US.msi` ||
        typeof source.sha256 !== "string" || !sha256.test(source.sha256) ||
        typeof source.productCode !== "string" || !productCode.test(source.productCode)) {
      throw new Error(`Invalid Windows MSI migration source: ${tag}.`);
    }
    downloads.push({ tag, name: source.asset, hash: source.sha256 });
  }

  const { tag, commit, sha256: hash } = upgradeSource ?? {};
  if (typeof tag !== "string" || !stableTag.test(tag) ||
      typeof commit !== "string" || !/^[a-f0-9]{40}$/.test(commit) ||
      typeof hash !== "string" || !sha256.test(hash)) {
    throw new Error("Invalid Windows NSIS upgrade source.");
  }
  const prefix = `Filament-Manager_${tag.slice(1)}`;
  downloads.push(
    { tag, name: `${prefix}_x64-setup.exe`, hash },
    { tag, name: "SHA256SUMS-windows.txt" },
    { tag, name: `${prefix}_provenance.sigstore.json` },
  );
  return downloads;
}

function isPublishedStable(release) {
  return !release.draft && !release.prerelease;
}

export function planRetention({ releases, latestTag, msiSources, upgradeSource }) {
  if (!Array.isArray(releases)) throw new Error("Missing GitHub release inventory.");
  const byTag = new Map();
  const ids = new Set();
  for (const release of releases) {
    if (!release || !Number.isSafeInteger(release.id) || release.id <= 0 ||
        typeof release.tag_name !== "string" || !release.tag_name.trim() ||
        typeof release.draft !== "boolean" || typeof release.prerelease !== "boolean" ||
        !Array.isArray(release.assets)) {
      throw new Error("GitHub returned incomplete release metadata.");
    }
    if (!release.draft && (!publishedTimestamp.test(release.published_at) ||
        typeof release.published_at !== "string" ||
        !Number.isFinite(Date.parse(release.published_at)))) {
      throw new Error(`Missing publication date for ${release.tag_name}.`);
    }
    if (byTag.has(release.tag_name) || ids.has(release.id)) {
      throw new Error(`Duplicate release in the inventory: ${release.tag_name}.`);
    }
    byTag.set(release.tag_name, release);
    ids.add(release.id);
  }
  const latest = byTag.get(latestTag);
  if (!latest || !isPublishedStable(latest)) {
    throw new Error("GitHub Latest is missing from the published stable releases.");
  }

  const newest = releases.filter(isPublishedStable).sort((a, b) =>
    Date.parse(b.published_at) - Date.parse(a.published_at) || b.id - a.id);
  const protectedTags = new Set([latestTag, ...newest.slice(0, 3).map((release) => release.tag_name)]);
  for (const { tag, name, hash } of windowsDownloads(msiSources, upgradeSource)) {
    const release = byTag.get(tag);
    if (!release || !isPublishedStable(release)) {
      throw new Error(`Windows migration tests require the published release ${tag}.`);
    }
    const matches = release.assets.filter((asset) => asset?.name === name);
    const [asset] = matches;
    if (matches.length !== 1 || asset.state !== "uploaded" || !Number.isSafeInteger(asset.size) ||
        asset.size <= 0 || (hash && asset.digest !== `sha256:${hash}`)) {
      throw new Error(`Missing or invalid Windows migration asset: ${tag}/${name}.`);
    }
    protectedTags.add(tag);
  }
  const keep = [];
  const remove = [];
  for (const release of releases) {
    if (isPublishedStable(release) && !protectedTags.has(release.tag_name)) remove.push(release);
    else keep.push(release);
  }
  return { keep, remove };
}
