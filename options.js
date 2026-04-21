/**
 * options.js
 *
 * Manages the settings page:
 *   - Reads / writes the selected AI provider and API credentials.
 *   - Persists to chrome.storage.local so the background worker can read them.
 *   - Never hardcodes keys; all values are user-supplied.
 */

const STORAGE_KEYS = {
  selectedProvider: "selectedProvider",
  openaiApiKey: "openaiApiKey",
  anthropicApiKey: "anthropicApiKey",
  hubspotAccessToken: "hubspotAccessToken",
};

const els = {
  openaiApiKey: document.getElementById("openaiApiKey"),
  anthropicApiKey: document.getElementById("anthropicApiKey"),
  hubspotAccessToken: document.getElementById("hubspotAccessToken"),
  saveBtn: document.getElementById("saveBtn"),
  resetBtn: document.getElementById("resetBtn"),
  status: document.getElementById("status"),
  providerRadios: document.querySelectorAll(
    'input[name="selectedProvider"]',
  ),
  providerCards: document.querySelectorAll(".radio-card"),
};

function setStatus(kind, message) {
  els.status.className = kind || "";
  els.status.textContent = message || "";
  if (kind) {
    setTimeout(() => {
      if (els.status.textContent === message) {
        els.status.textContent = "";
        els.status.className = "";
      }
    }, 3500);
  }
}

function getSelectedProvider() {
  const checked = Array.from(els.providerRadios).find((r) => r.checked);
  return checked?.value || "openai";
}

function setSelectedProvider(provider) {
  const value = provider === "anthropic" ? "anthropic" : "openai";
  els.providerRadios.forEach((r) => {
    r.checked = r.value === value;
  });
  els.providerCards.forEach((card) => {
    card.classList.toggle("selected", card.dataset.provider === value);
  });
}

async function loadSettings() {
  const data = await chrome.storage.local.get(Object.values(STORAGE_KEYS));
  setSelectedProvider(data.selectedProvider || "openai");
  els.openaiApiKey.value = data.openaiApiKey || "";
  els.anthropicApiKey.value = data.anthropicApiKey || "";
  els.hubspotAccessToken.value = data.hubspotAccessToken || "";
}

async function saveSettings() {
  const provider = getSelectedProvider();
  const openaiApiKey = els.openaiApiKey.value.trim();
  const anthropicApiKey = els.anthropicApiKey.value.trim();
  const hubspotAccessToken = els.hubspotAccessToken.value.trim();

  // Soft validation: warn (but still save) if the active provider's key is
  // missing or the HubSpot token is missing. The background worker enforces
  // hard validation before making API calls.
  const warnings = [];
  if (!hubspotAccessToken) warnings.push("HubSpot token");
  if (provider === "openai" && !openaiApiKey) warnings.push("OpenAI API key");
  if (provider === "anthropic" && !anthropicApiKey)
    warnings.push("Anthropic API key");

  try {
    await chrome.storage.local.set({
      [STORAGE_KEYS.selectedProvider]: provider,
      [STORAGE_KEYS.openaiApiKey]: openaiApiKey,
      [STORAGE_KEYS.anthropicApiKey]: anthropicApiKey,
      [STORAGE_KEYS.hubspotAccessToken]: hubspotAccessToken,
    });

    if (warnings.length) {
      setStatus(
        "error",
        `Saved, but missing: ${warnings.join(", ")}.`,
      );
    } else {
      setStatus("success", "Settings saved.");
    }
  } catch (err) {
    setStatus("error", `Failed to save: ${err?.message || err}`);
  }
}

async function resetSettings() {
  if (!confirm("Clear all saved API keys and settings?")) return;
  await chrome.storage.local.remove(Object.values(STORAGE_KEYS));
  await loadSettings();
  setStatus("success", "Settings cleared.");
}

els.providerCards.forEach((card) => {
  card.addEventListener("click", () => {
    const provider = card.dataset.provider;
    setSelectedProvider(provider);
  });
});

els.providerRadios.forEach((radio) => {
  radio.addEventListener("change", () => setSelectedProvider(radio.value));
});

document.querySelectorAll("button.reveal").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    // The button lives inside the <label>, so without this the label toggles
    // the input's focus and the click feels off.
    e.preventDefault();
    const target = document.getElementById(btn.dataset.target);
    if (!target) return;
    const isHidden = target.type === "password";
    target.type = isHidden ? "text" : "password";
    btn.textContent = isHidden ? "Hide" : "Show";
  });
});

els.saveBtn.addEventListener("click", saveSettings);
els.resetBtn.addEventListener("click", resetSettings);

loadSettings();
