/**
 * popup.js
 *
 * The popup is intentionally thin:
 *   - It reads the selected AI provider from chrome.storage.local so it can
 *     display a badge showing which LLM will be used.
 *   - It forwards the "Save to HubSpot" click to the background service
 *     worker, which orchestrates scraping → LLM → HubSpot.
 *   - It renders loading / success / error states returned from background.
 */

const els = {
  providerBadge: document.getElementById("providerBadge"),
  providerLabel: document.getElementById("providerLabel"),
  tabInfo: document.getElementById("tabInfo"),
  saveBtn: document.getElementById("saveBtn"),
  optionsBtn: document.getElementById("optionsBtn"),
  optionsLink: document.getElementById("optionsLink"),
  status: document.getElementById("status"),
};

/** Show a status message in the popup. */
function setStatus(kind, message) {
  els.status.className = kind || "";
  els.status.innerHTML = "";
  if (!kind) {
    els.status.style.display = "none";
    return;
  }
  if (kind === "info") {
    const s = document.createElement("span");
    s.className = "spinner";
    els.status.appendChild(s);
  }
  els.status.appendChild(document.createTextNode(message));
}

/** Update the provider badge UI based on the stored preference. */
function renderProviderBadge(provider) {
  const label = provider === "anthropic" ? "Anthropic" : "OpenAI";
  els.providerLabel.textContent = label;
  els.providerBadge.classList.remove("openai", "anthropic");
  els.providerBadge.classList.add(provider === "anthropic" ? "anthropic" : "openai");
}

/** Query the active tab so we can show the user which profile we'll scrape. */
async function getActiveTab() {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  return tab;
}

/** Guard: only enable Save when we're actually on a LinkedIn profile. */
function isLinkedInProfileUrl(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    return (
      u.hostname.endsWith("linkedin.com") && u.pathname.startsWith("/in/")
    );
  } catch {
    return false;
  }
}

async function init() {
  // Load the current provider preference so the badge reflects it.
  const { selectedProvider = "openai" } = await chrome.storage.local.get(
    "selectedProvider",
  );
  renderProviderBadge(selectedProvider);

  const tab = await getActiveTab();
  if (!tab) {
    els.tabInfo.textContent = "Unable to read the active tab.";
    setStatus("error", "Could not access the active tab.");
    return;
  }

  if (!isLinkedInProfileUrl(tab.url)) {
    els.tabInfo.textContent = tab.title || tab.url || "Unknown tab";
    setStatus(
      "warning",
      "Open a LinkedIn profile (linkedin.com/in/…) to scrape it.",
    );
    els.saveBtn.disabled = true;
    return;
  }

  els.tabInfo.textContent = tab.title || tab.url;
  els.saveBtn.disabled = false;
}

/** Kick off the full scrape → AI → HubSpot pipeline via the background worker. */
async function handleSave() {
  els.saveBtn.disabled = true;
  setStatus("info", "Scraping profile and contacting AI…");

  try {
    const tab = await getActiveTab();
    if (!tab || !isLinkedInProfileUrl(tab.url)) {
      throw new Error("You must be on a LinkedIn profile to save a contact.");
    }

    const response = await chrome.runtime.sendMessage({
      type: "SAVE_CONTACT",
      tabId: tab.id,
    });

    if (!response) {
      throw new Error(
        "No response from background service worker. Try reloading the extension.",
      );
    }

    if (response.ok) {
      const name = [response.contact?.firstName, response.contact?.lastName]
        .filter(Boolean)
        .join(" ");
      setStatus(
        "success",
        `Created HubSpot contact${name ? ` for ${name}` : ""}.`,
      );
    } else {
      setStatus("error", response.error || "Something went wrong.");
    }
  } catch (err) {
    setStatus("error", err?.message || String(err));
  } finally {
    els.saveBtn.disabled = false;
  }
}

els.saveBtn.addEventListener("click", handleSave);
els.optionsBtn.addEventListener("click", () => chrome.runtime.openOptionsPage());
els.optionsLink.addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

// React to provider changes made in the Options page while the popup is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.selectedProvider) {
    renderProviderBadge(changes.selectedProvider.newValue || "openai");
  }
});

init();
