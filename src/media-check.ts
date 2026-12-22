import type { Page } from "playwright";
// Captions on the page's videos (WCAG 1.2.2). A video with no captions track is found by axe-core
// (video-caption). This reads each captions file the page links and finds one that cannot be loaded,
// is empty, or stops long before the video does. Whether the words are right still needs a person.

// Reads cue times from WebVTT or SRT text, in seconds.
export function parseCaptions(text: string) {
  const time = (value) => {
    const parts = value.trim().replace(",", ".").split(":").map(Number);
    return parts.reduce((total, part: string) => total * 60 + part, 0);
  };
  const cues = [];
  for (const match of String(text ?? "").matchAll(/((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/g)) {
    const [start, end] = [time(match[1]), time(match[2])];
    if (end > start) cues.push({ start, end });
  }
  return cues;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

// Says what is wrong with one captions file, or returns null. duration is the video's length, if known.
export function captionProblem({ status, cues, duration }) {
  if (status && status !== 200) return `could not be loaded (HTTP ${status})`;
  if (!cues.length) return "has no captions in it";
  if (!(duration > 10)) return null;
  const lastEnd = Math.max(...cues.map(({ end }) => end));
  // Overlapping cues are counted once.
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  let covered = 0;
  let reach = 0;
  for (const { start, end } of sorted) {
    if (end > reach) covered += end - Math.max(start, reach);
    reach = Math.max(reach, end);
  }
  if (lastEnd < duration * 0.7) return `ends at ${clock(lastEnd)}, but the video runs ${clock(duration)}`;
  if (covered < duration * 0.3) return `shows captions for only ${Math.round((covered / duration) * 100)}% of the ${clock(duration)} video`;
  return null;
}

export async function checkCaptions(page: Page, { limit = 5 } = {}) {
  const videos = await page.evaluate(async (most) => {
    const selector = (element: HTMLElement) => {
      if (element.id) return `#${CSS.escape(element.id)}`;
      const path = [];
      for (let item = element; item && item !== document.documentElement; item = item.parentElement) {
        path.unshift(`${item.localName}:nth-of-type(${[...item.parentElement.children].filter((child) => child.localName === item.localName).indexOf(item) + 1})`);
      }
      return path.join(" > ");
    };
    const found = [...document.querySelectorAll<HTMLElement>("video")].filter((video) => video.checkVisibility()).slice(0, most);
    return Promise.all(found.map(async (video) => {
      // The length is known once the metadata has loaded; a video set to preload nothing may never say.
      if (video.readyState < 1 && video.preload !== "none") {
        await new Promise((resolve) => { video.addEventListener("loadedmetadata", resolve, { once: true }); setTimeout(resolve, 3000); });
      }
      const tracks = [...video.querySelectorAll<HTMLElement>("track")].filter((track) => /^(?:captions|subtitles)$/i.test(track.kind || "subtitles") && track.src);
      const clone = video.cloneNode(false);
      return { target: selector(video), html: clone.outerHTML.slice(0, 1200), duration: Number.isFinite(video.duration) ? video.duration : null, tracks: tracks.map((track) => ({ src: track.src, label: track.label || track.srclang || "captions" })) };
    }));
  }, limit);
  const findings = [];
  for (const video of videos) {
    for (const track of video.tracks) {
      let status = 0;
      let cues = [];
      try {
        const response = await page.request.get(track.src, { timeout: 15_000, maxRedirects: 2 });
        status = response.status();
        if (status === 200) cues = parseCaptions((await response.text()).slice(0, 2_000_000));
      } catch {
        status = -1;
      }
      const problem = status === -1 ? "could not be loaded" : captionProblem({ status, cues, duration: video.duration });
      if (problem) {
        findings.push({ rule: "sr-captions-incomplete", targets: [video.target], count: 1, html: video.html, computed: null,
          summary: `The captions file "${track.label}" ${problem}. Whether the captions are accurate still needs a person.` });
      }
    }
  }
  return findings;
}
