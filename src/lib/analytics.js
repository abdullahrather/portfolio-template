import { useEffect } from "react";
import { SITE } from "./site";

// The Umami website ID, from site.json. Umami counts visits without cookies and without
// storing anything that identifies a visitor, so there is nothing to ask and no banner.
// Left empty, the site loads no analytics.
const UMAMI_ID = SITE.umamiWebsiteId;
const UMAMI_SCRIPT = "https://cloud.umami.is/script.js";

/** Loads Umami, which then counts the page view. Nothing is requested without an ID. */
export const startAnalytics = () => {
  if (!UMAMI_ID || document.querySelector(`script[src="${UMAMI_SCRIPT}"]`)) return;
  const script = document.createElement("script");
  script.defer = true;
  script.src = UMAMI_SCRIPT;
  script.dataset.websiteId = UMAMI_ID;
  document.head.appendChild(script);
};

export function trackEvent(eventName, params = {}) {
  window.umami?.track(eventName, { site_language: document.documentElement.lang, ...params });
}

export function trackLink(href, label = "", category = "link") {
  trackEvent("link_click", {
    link_url: href,
    link_label: label,
    link_category: category,
  });
}

/** Sends section_view the first time each section reaches the middle of the screen. */
export const useSectionTracking = (ids) => {
  const key = ids.join(",");

  useEffect(() => {
    const seen = new Set();
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach(({ isIntersecting, target }) => {
          if (!isIntersecting || seen.has(target.id)) return;
          seen.add(target.id);
          trackEvent("section_view", { section: target.id });
        });
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    key.split(",").forEach((id) => {
      const section = document.getElementById(id);
      if (section) observer.observe(section);
    });
    return () => observer.disconnect();
  }, [key]);
};
