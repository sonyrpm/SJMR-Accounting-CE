// Shows the latest public Windows installer from this repository's GitHub Releases. Nothing is sent to any other server.
(async () => {
  const label = document.getElementById("release");
  const get = document.getElementById("get");
  if (!label || !get) return;
  try {
    const response = await fetch("https://api.github.com/repos/sonyrpm/SJMR-Accounting-CE/releases/latest", {
      credentials: "omit", cache: "no-store", headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(5000)
    });
    if (response.status === 404) { label.textContent = "Coming soon · The first public Windows release is pending."; return; }
    if (!response.ok) throw new Error("Release check failed");
    const release = await response.json();
    const setup = (release.assets || []).find((a) => /^SJMR-Accounting-Community-Setup-[\d_-]+\.exe$/.test(a.name));
    if (!setup || !/^https:\/\/github\.com\//.test(setup.browser_download_url)) {
      label.textContent = "Coming soon · The first public Windows release is pending.";
      return;
    }
    get.href = setup.browser_download_url;
    get.hidden = false;
    label.textContent = "Latest release · " + String(release.tag_name || "").slice(0, 60);
  } catch {
    label.textContent = "Unable to check for a Windows release. Please try again later.";
  }
})();
