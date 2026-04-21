# 1-Click CRM Scraper

A Manifest V3 Chrome Extension that scrapes a LinkedIn profile, uses
**OpenAI** or **Anthropic** to format the data and generate a 1-sentence
icebreaker, and then creates a new Contact in **HubSpot** — in one click.

Built with vanilla JavaScript, HTML, and CSS. No build step, no bundler.

## File layout

```
manifest.json   Manifest V3 config (permissions + host permissions).
popup.html      Popup UI (inline CSS).
popup.js        Popup logic — messages the background worker.
options.html    Settings page (inline CSS).
options.js      Settings logic — persists provider + API keys to chrome.storage.
content.js      Scrapes the LinkedIn profile DOM (name, title, company, about).
background.js   MV3 service worker — orchestrates scrape → LLM → HubSpot.
```

## Installation (developer mode)

1. Visit `chrome://extensions` in Chrome (or a Chromium-based browser).
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select this folder.
4. Open the extension's **Options** / **Settings** page and fill in:
   - **AI provider** — OpenAI or Anthropic.
   - **OpenAI API key** — starts with `sk-…`.
   - **Anthropic API key** — starts with `sk-ant-…`.
   - **HubSpot Private App access token** — starts with `pat-…`, with the
     `crm.objects.contacts.write` scope enabled.

> API keys are stored in `chrome.storage.local` on your machine. Nothing is
> hardcoded, and nothing is shipped to any third party except the provider
> you explicitly configure.

## Usage

1. Navigate to a LinkedIn profile (`https://www.linkedin.com/in/...`).
2. Click the extension icon.
3. Click **Save to HubSpot**.
4. The popup will show loading → success (with the new contact's name) or a
   detailed error message if something went wrong (bad API key, DOM scrape
   failure, HubSpot rejection, etc.).

## Flow

```
popup.js ──SAVE_CONTACT──▶ background.js
                           │
                           ▼
                  chrome.scripting.executeScript → content.js (scrape)
                           │
                           ▼
                  chrome.storage.local → {provider, apiKeys, hubspotToken}
                           │
                           ▼
           ┌────────────┴────────────┐
           ▼                         ▼
 OpenAI /v1/chat/completions   Anthropic /v1/messages
 (gpt-4o-mini)                 (claude-3-haiku-20240307)
           │                         │
           └────────────┬────────────┘
                        ▼
           Parse JSON {firstName, lastName, jobTitle, company, icebreaker}
                        │
                        ▼
           POST https://api.hubapi.com/crm/v3/objects/contacts
                        │
                        ▼
             Response → popup.js (success / error)
```

## LLM prompt

Both providers receive the same instruction:

> Take this raw LinkedIn data. Return ONLY a valid JSON object with
> `firstName`, `lastName`, `jobTitle`, `company`, and a 1-sentence
> `icebreaker`. Do not include markdown formatting or backticks.

## HubSpot property mapping

| AI field      | HubSpot property |
| ------------- | ---------------- |
| `firstName`   | `firstname`      |
| `lastName`    | `lastname`       |
| `jobTitle`    | `jobtitle`       |
| `company`     | `company`        |
| `icebreaker`  | `message`        |
| (profile URL) | `website`        |

## Notes

- LinkedIn rewrites its DOM frequently. `content.js` tries several selectors
  before giving up, but a markup refresh may eventually require updates.
- The extension will refuse to create a HubSpot contact if the AI response
  has no `firstName` _and_ no `lastName`.
