/**
 * background.js (MV3 service worker, ES module)
 *
 * The "brain" of the extension. Responsibilities:
 *   1. Receive SAVE_CONTACT messages from popup.js.
 *   2. Inject content.js into the active LinkedIn tab to scrape raw data.
 *   3. Read API credentials + the selectedProvider preference from storage.
 *   4. Route the scraped text through OpenAI or Anthropic to produce a
 *      structured JSON contact plus a 1-sentence icebreaker.
 *   5. POST the structured contact to HubSpot's Contacts API.
 *   6. Return a structured { ok, contact?, error? } response to the popup.
 *
 * Error handling philosophy: fail fast with a human-readable `error` string
 * that the popup can render verbatim.
 */

const SHARED_PROMPT =
  "Take this raw LinkedIn data. Return ONLY a valid JSON object with " +
  "'firstName', 'lastName', 'jobTitle', 'company', and a 1-sentence " +
  "'icebreaker'. Do not include markdown formatting or backticks.";

// ---------------------------------------------------------------------------
// Message entry point
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "SAVE_CONTACT") return false;

  // Run the async pipeline and reply when it finishes. Returning `true`
  // keeps the message channel open until sendResponse is called.
  handleSaveContact(message.tabId)
    .then((result) => sendResponse(result))
    .catch((err) => {
      console.error("[CRM Scraper] Unhandled error:", err);
      sendResponse({
        ok: false,
        error: err?.message || "Unexpected error in background worker.",
      });
    });

  return true;
});

// ---------------------------------------------------------------------------
// Main pipeline
// ---------------------------------------------------------------------------

async function handleSaveContact(tabId) {
  if (!tabId) {
    return { ok: false, error: "Missing active tab id." };
  }

  // Step 1: scrape the LinkedIn DOM.
  let scraped;
  try {
    scraped = await scrapeLinkedInTab(tabId);
  } catch (err) {
    return {
      ok: false,
      error: `Could not scrape LinkedIn: ${err?.message || err}`,
    };
  }

  if (!scraped || (!scraped.name && !scraped.headline && !scraped.about)) {
    return {
      ok: false,
      error:
        "Could not find any profile data on this page. Make sure the profile has fully loaded.",
    };
  }

  // Step 2: load credentials + provider choice.
  const settings = await chrome.storage.local.get([
    "selectedProvider",
    "openaiApiKey",
    "anthropicApiKey",
    "hubspotAccessToken",
  ]);
  const provider = settings.selectedProvider === "anthropic" ? "anthropic" : "openai";

  if (!settings.hubspotAccessToken) {
    return {
      ok: false,
      error: "HubSpot access token is not set. Open Settings to add it.",
    };
  }

  // Step 3: call the chosen AI provider.
  let contact;
  try {
    if (provider === "anthropic") {
      if (!settings.anthropicApiKey) {
        return {
          ok: false,
          error: "Anthropic API key is not set. Open Settings to add it.",
        };
      }
      contact = await callAnthropic(settings.anthropicApiKey, scraped);
    } else {
      if (!settings.openaiApiKey) {
        return {
          ok: false,
          error: "OpenAI API key is not set. Open Settings to add it.",
        };
      }
      contact = await callOpenAI(settings.openaiApiKey, scraped);
    }
  } catch (err) {
    return {
      ok: false,
      error: `AI request failed: ${err?.message || err}`,
    };
  }

  if (!contact || typeof contact !== "object") {
    return { ok: false, error: "AI returned an unparseable response." };
  }

  // Step 4: POST to HubSpot.
  try {
    await createHubSpotContact(settings.hubspotAccessToken, contact, scraped);
  } catch (err) {
    return {
      ok: false,
      error: `HubSpot request failed: ${err?.message || err}`,
    };
  }

  return { ok: true, contact, provider };
}

// ---------------------------------------------------------------------------
// LinkedIn scraping
// ---------------------------------------------------------------------------

/** Inject content.js into the given tab and return the scraped payload. */
async function scrapeLinkedInTab(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"],
  });

  const first = results?.[0];
  if (!first) throw new Error("No result returned from content script.");
  if (!first.result) {
    throw new Error(
      "Scraper returned no data. Is this a linkedin.com/in/ profile?",
    );
  }
  return first.result;
}

// ---------------------------------------------------------------------------
// LLM providers
// ---------------------------------------------------------------------------

/**
 * Build the plaintext payload we pass to the LLM. Keeping this deterministic
 * makes the JSON parsing far more reliable.
 */
function buildRawProfileText(scraped) {
  const lines = [];
  if (scraped.name) lines.push(`Full name: ${scraped.name}`);
  if (scraped.headline) lines.push(`Headline / role: ${scraped.headline}`);
  if (scraped.company) lines.push(`Current company: ${scraped.company}`);
  if (scraped.about) lines.push(`About:\n${scraped.about}`);
  if (scraped.url) lines.push(`Profile URL: ${scraped.url}`);
  return lines.join("\n\n");
}

/**
 * Attempt to parse an LLM response as JSON, being tolerant of the occasional
 * stray whitespace, markdown fence, or leading/trailing prose.
 */
function parseLooseJson(text) {
  if (!text || typeof text !== "string") {
    throw new Error("AI response was empty.");
  }

  let cleaned = text.trim();

  // Strip code fences like ```json ... ```
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    // Last-ditch: grab the first {...} block.
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch (err) {
        throw new Error(`AI did not return valid JSON: ${err.message}`);
      }
    }
    throw new Error("AI did not return a JSON object.");
  }
}

/** Call OpenAI (Chat Completions, gpt-4o-mini). */
async function callOpenAI(apiKey, scraped) {
  const rawProfile = buildRawProfileText(scraped);

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      temperature: 0.4,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are a data-extraction assistant. Always respond with a single valid JSON object and no extra text.",
        },
        {
          role: "user",
          content: `${SHARED_PROMPT}\n\nRAW LINKEDIN DATA:\n${rawProfile}`,
        },
      ],
    }),
  });

  if (!response.ok) {
    const text = await safeText(response);
    throw new Error(
      `OpenAI returned ${response.status}: ${extractApiErrorMessage(text)}`,
    );
  }

  const json = await response.json();
  const content = json?.choices?.[0]?.message?.content;
  return parseLooseJson(content);
}

/** Call Anthropic (Messages API, claude-3-haiku-20240307). */
async function callAnthropic(apiKey, scraped) {
  const rawProfile = buildRawProfileText(scraped);

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      // Required to call the Anthropic API directly from a browser-like
      // context such as a Chrome extension service worker.
      "anthropic-dangerous-direct-browser-access": "true",
      "anthropic-dangerously-allow-browser": "true",
    },
    body: JSON.stringify({
      model: "claude-3-haiku-20240307",
      max_tokens: 512,
      temperature: 0.4,
      system:
        "You are a data-extraction assistant. Always respond with a single valid JSON object and no extra text.",
      messages: [
        {
          role: "user",
          content: `${SHARED_PROMPT}\n\nRAW LINKEDIN DATA:\n${rawProfile}`,
        },
      ],
    }),
  });

  if (!response.ok) {
    const text = await safeText(response);
    throw new Error(
      `Anthropic returned ${response.status}: ${extractApiErrorMessage(text)}`,
    );
  }

  const json = await response.json();
  // Anthropic returns content as an array of blocks; concatenate any text blocks.
  const content = Array.isArray(json?.content)
    ? json.content
        .filter((b) => b?.type === "text")
        .map((b) => b.text)
        .join("\n")
    : "";
  return parseLooseJson(content);
}

// ---------------------------------------------------------------------------
// HubSpot
// ---------------------------------------------------------------------------

/**
 * Create (or optimistically try to create) a HubSpot contact from the
 * structured AI output. The icebreaker is stored in HubSpot's standard
 * `message` property, which most portals have enabled by default.
 */
async function createHubSpotContact(accessToken, contact, scraped) {
  const properties = {};
  if (contact.firstName) properties.firstname = String(contact.firstName);
  if (contact.lastName) properties.lastname = String(contact.lastName);
  if (contact.jobTitle) properties.jobtitle = String(contact.jobTitle);
  if (contact.company) properties.company = String(contact.company);
  if (contact.icebreaker) properties.message = String(contact.icebreaker);
  if (scraped?.url) properties.website = String(scraped.url);

  if (!properties.firstname && !properties.lastname) {
    throw new Error(
      "AI response was missing both firstName and lastName; refusing to create an empty contact.",
    );
  }

  const response = await fetch(
    "https://api.hubapi.com/crm/v3/objects/contacts",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ properties }),
    },
  );

  if (!response.ok) {
    const text = await safeText(response);
    throw new Error(
      `HubSpot returned ${response.status}: ${extractApiErrorMessage(text)}`,
    );
  }

  return response.json();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function safeText(response) {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

/** Pull the most human-readable message out of an arbitrary API error body. */
function extractApiErrorMessage(text) {
  if (!text) return "no response body";
  try {
    const json = JSON.parse(text);
    if (typeof json === "string") return json;
    return (
      json?.error?.message ||
      json?.message ||
      json?.error ||
      JSON.stringify(json).slice(0, 300)
    );
  } catch {
    return text.slice(0, 300);
  }
}
