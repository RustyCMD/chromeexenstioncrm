/**
 * content.js
 *
 * Injected on-demand (via chrome.scripting.executeScript) into the active
 * LinkedIn profile tab. It scrapes the prospect's:
 *   - Name
 *   - Job title / headline
 *   - Current company
 *   - "About" section text
 *
 * LinkedIn rewrites its class names frequently, so every selector below is
 * defensive: we try several known shapes and fall back to broader heuristics
 * before giving up. The script returns a single plain object that the
 * background worker will forward to the chosen LLM.
 */

(() => {
  /**
   * Safely get the trimmed text of the first element matching any of the
   * provided selectors. Returns an empty string if nothing matches.
   */
  function queryText(selectors, root = document) {
    for (const selector of selectors) {
      const el = root.querySelector(selector);
      const text = el?.textContent?.replace(/\s+/g, " ").trim();
      if (text) return text;
    }
    return "";
  }

  /** Get the prospect's display name. */
  function getName() {
    return queryText([
      "main h1",
      "h1.text-heading-xlarge",
      "section.pv-top-card h1",
      ".pv-text-details__left-panel h1",
    ]);
  }

  /** Headline / current role blurb shown beneath the name. */
  function getHeadline() {
    return queryText([
      "main .text-body-medium.break-words",
      ".pv-text-details__left-panel .text-body-medium",
      "section.pv-top-card .text-body-medium",
      ".top-card-layout__headline",
    ]);
  }

  /**
   * Try to find the current company. LinkedIn exposes it in several places:
   *   - An aria-labeled "Current company" button near the top card.
   *   - The first item in the Experience section.
   */
  function getCompany() {
    const buttonLabel = document
      .querySelector('button[aria-label*="Current company"]')
      ?.getAttribute("aria-label");
    if (buttonLabel) {
      return buttonLabel.replace(/^Current company:\s*/i, "").trim();
    }

    const topCardCompany = queryText([
      "main section.pv-top-card .pv-text-details__right-panel button span",
      "ul.pv-text-details__right-panel-item-container li span",
    ]);
    if (topCardCompany) return topCardCompany;

    // Experience section fallback: first role's company name.
    const experienceSection =
      document.querySelector('section[data-view-name="profile-card"] #experience')
        ?.closest("section") ||
      document.getElementById("experience")?.closest("section");

    if (experienceSection) {
      const firstRole = experienceSection.querySelector(
        "li .t-14.t-normal span[aria-hidden='true']",
      );
      const text = firstRole?.textContent?.trim();
      if (text) {
        // Often formatted as "Company Name · Full-time" — strip the employment type.
        return text.split("·")[0].trim();
      }
    }

    return "";
  }

  /**
   * Extract the "About" section text. LinkedIn typically renders it inside
   * a section with id="about", and the full text lives in a nested span
   * with aria-hidden="true".
   */
  function getAbout() {
    const aboutAnchor = document.getElementById("about");
    const section = aboutAnchor?.closest("section");
    if (!section) return "";

    const candidates = [
      "div.display-flex span[aria-hidden='true']",
      ".pv-shared-text-with-see-more span[aria-hidden='true']",
      ".inline-show-more-text span[aria-hidden='true']",
      "span[aria-hidden='true']",
    ];

    for (const selector of candidates) {
      const el = section.querySelector(selector);
      const text = el?.innerText?.trim();
      if (text && text.length > 20) return text;
    }
    return "";
  }

  const name = getName();
  const headline = getHeadline();
  const company = getCompany();
  const about = getAbout();

  // Even if a field is missing we still return the others; the LLM and the
  // background worker can decide whether the result is usable.
  const data = {
    url: window.location.href,
    name,
    headline,
    company,
    about,
  };

  // executeScript's returned value for the last expression in the IIFE. We
  // intentionally leave this expression so chrome.scripting collects it via
  // the `result` field on the InjectionResult.
  return data;
})();
