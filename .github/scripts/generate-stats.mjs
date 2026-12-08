import fs from "node:fs";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || process.env.GITHUB_REPOSITORY_OWNER || "haiyoucuv";
const TOKEN = process.env.STATS_TOKEN || process.env.GITHUB_TOKEN;
const LANGS_COUNT = Number(process.env.LANGS_COUNT || 6);
const HIDE_LANGS = new Set(
  (process.env.HIDE_LANGS || "makefile")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);
const OUT_DIR = path.resolve(process.env.OUT_DIR || "dist");

if (!TOKEN) {
  console.error("Missing GITHUB_TOKEN or STATS_TOKEN environment variable.");
  process.exit(1);
}

async function graphql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "haiyoucuv-profile-stats-generator",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    throw new Error(`GitHub GraphQL HTTP ${res.status}: ${await res.text()}`);
  }
  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

const USER_STATS_QUERY = `
  query($login: String!, $after: String) {
    user(login: $login) {
      name
      login
      contributionsCollection {
        totalCommitContributions
        restrictedContributionsCount
      }
      pullRequests(first: 1) {
        totalCount
      }
      openIssues: issues(states: OPEN) {
        totalCount
      }
      closedIssues: issues(states: CLOSED) {
        totalCount
      }
      repositoriesContributedTo(first: 1, contributionTypes: [COMMIT, ISSUE, PULL_REQUEST, REPOSITORY]) {
        totalCount
      }
      repositories(first: 100, ownerAffiliations: OWNER, isFork: false, orderBy: { direction: DESC, field: STARGAZERS }, after: $after) {
        nodes {
          name
          stargazerCount
          languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
            edges {
              size
              node {
                name
                color
              }
            }
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

async function fetchStats(login) {
  let after = null;
  let totalStars = 0;
  let displayName = login;
  let commits = 0;
  let prs = 0;
  let issues = 0;
  let contributedTo = 0;
  const langMap = new Map();

  for (let page = 0; page < 10; page++) {
    const data = await graphql(USER_STATS_QUERY, { login, after });
    const u = data.user;
    if (!u) throw new Error(`User not found: ${login}`);

    if (page === 0) {
      displayName = u.name || u.login;
      commits =
        (u.contributionsCollection?.totalCommitContributions || 0) +
        (u.contributionsCollection?.restrictedContributionsCount || 0);
      prs = u.pullRequests?.totalCount || 0;
      issues = (u.openIssues?.totalCount || 0) + (u.closedIssues?.totalCount || 0);
      contributedTo = u.repositoriesContributedTo?.totalCount || 0;
    }

    for (const repo of u.repositories?.nodes || []) {
      totalStars += repo.stargazerCount || 0;
      for (const edge of repo.languages?.edges || []) {
        const name = edge.node?.name;
        if (!name || HIDE_LANGS.has(name.toLowerCase())) continue;
        const prev = langMap.get(name) || { name, color: edge.node?.color || "#8b949e", size: 0 };
        prev.size += edge.size || 0;
        langMap.set(name, prev);
      }
    }

    if (!u.repositories?.pageInfo?.hasNextPage) break;
    after = u.repositories.pageInfo.endCursor;
  }

  const allLangs = [...langMap.values()].sort((a, b) => b.size - a.size).slice(0, LANGS_COUNT);
  const totalBytes = allLangs.reduce((s, l) => s + l.size, 0) || 1;
  const topLangs = allLangs.map((l) => ({
    ...l,
    pct: (l.size / totalBytes) * 100,
  }));

  return { displayName, login, totalStars, commits, prs, issues, contributedTo, topLangs };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtNum(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function computeRank({ commits, prs, issues, totalStars }) {
  const score = commits * 0.5 + prs * 4 + issues * 1.5 + totalStars * 3;
  if (score >= 2000) return { grade: "S+", pct: 95 };
  if (score >= 1000) return { grade: "A+", pct: 86 };
  if (score >= 450) return { grade: "A", pct: 76 };
  if (score >= 200) return { grade: "A-", pct: 68 };
  if (score >= 80) return { grade: "B+", pct: 58 };
  return { grade: "B", pct: 48 };
}

const THEMES = {
  light: {
    bg: "#ffffff",
    title: "#2f80ed",
    text: "#434d58",
    muted: "#656d76",
    icon: "#4c71f2",
    ring: "#2f80ed",
    ringTrack: "#e5e9f0",
    barTrack: "#eaecef",
  },
  dark: {
    bg: "#0d1117",
    title: "#58a6ff",
    text: "#c9d1d9",
    muted: "#8b949e",
    icon: "#79c0ff",
    ring: "#58a6ff",
    ringTrack: "#21262d",
    barTrack: "#21262d",
  },
};

function renderStatsSvg(stats, mode) {
  const c = THEMES[mode];
  const rank = computeRank(stats);
  const radius = 36;
  const circ = 2 * Math.PI * radius;
  const dashOffset = (circ * (1 - rank.pct / 100)).toFixed(2);
  const year = new Date().getUTCFullYear();

  const rows = [
    {
      label: "Total Stars Earned:",
      value: fmtNum(stats.totalStars),
      icon: "M8 .25a.75.75 0 01.673.418l1.882 3.815 4.21.612a.75.75 0 01.416 1.279l-3.046 2.97.719 4.192a.75.75 0 01-1.088.791L8 12.347l-3.766 1.98a.75.75 0 01-1.088-.79l.72-4.194L.818 6.374a.75.75 0 01.416-1.28l4.21-.611L7.327.668A.75.75 0 018 .25z",
    },
    {
      label: `Total Commits (${year}):`,
      value: fmtNum(stats.commits),
      icon: "M1.643 3.143L.427 1.927A.25.25 0 000 2.104V5.75c0 .138.112.25.25.25h3.646a.25.25 0 00.177-.427L2.715 4.215a6.5 6.5 0 11-1.18 4.458.75.75 0 10-1.493.154 8.001 8.001 0 101.6-5.684zM7.75 4a.75.75 0 01.75.75v2.992l2.028.812a.75.75 0 01-.557 1.392l-2.5-1A.75.75 0 017 8.25v-3.5A.75.75 0 017.75 4z",
    },
    {
      label: "Total PRs:",
      value: fmtNum(stats.prs),
      icon: "M7.177 3.073L9.573.677A.25.25 0 0110 .854v4.792a.25.25 0 01-.427.177L7.177 3.427a.25.25 0 010-.354zM3.75 2.5a.75.75 0 100 1.5.75.75 0 000-1.5zm-2.25.75a2.25 2.25 0 113 2.122v5.256a2.251 2.251 0 11-1.5 0V5.372A2.25 2.25 0 011.5 3.25zM11 2.5h-1V4h1a1 1 0 011 1v5.628a2.251 2.251 0 101.5 0V5A2.5 2.5 0 0011 2.5zm1 10.25a.75.75 0 111.5 0 .75.75 0 01-1.5 0zM3.75 12a.75.75 0 100 1.5.75.75 0 000-1.5z",
    },
    {
      label: "Total Issues:",
      value: fmtNum(stats.issues),
      icon: "M8 1.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM0 8a8 8 0 1116 0A8 8 0 010 8zm9 3a1 1 0 11-2 0 1 1 0 012 0zm-.25-6.25a.75.75 0 00-1.5 0v3.5a.75.75 0 001.5 0v-3.5z",
    },
    {
      label: "Contributed to (last year):",
      value: fmtNum(stats.contributedTo),
      icon: "M2 2.5A2.5 2.5 0 014.5 0h8.75a.75.75 0 01.75.75v12.5a.75.75 0 01-.75.75h-2.5a.75.75 0 110-1.5h1.75v-2h-8a1 1 0 00-.714 1.7.75.75 0 01-1.072 1.05A2.495 2.495 0 012 11.5v-9zm10.5-1V9h-8c-.356 0-.694.074-1 .208V2.5a1 1 0 011-1h8z",
    },
  ];

  const rowsMarkup = rows
    .map(
      (r, idx) => `
    <g transform="translate(24, ${54 + idx * 24})">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="${c.icon}">
        <path fill-rule="evenodd" d="${r.icon}"/>
      </svg>
      <text x="25" y="12.5" class="stat">${escapeXml(r.label)}</text>
      <text x="215" y="12.5" class="stat bold">${escapeXml(r.value)}</text>
    </g>`
    )
    .join("");

  return `<svg width="450" height="190" viewBox="0 0 450 190" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeXml(stats.displayName)}'s GitHub Stats">
  <style>
    .header { font: 600 17px 'Segoe UI', -apple-system, BlinkMacSystemFont, Ubuntu, sans-serif; fill: ${c.title}; }
    .stat { font: 600 13.5px 'Segoe UI', -apple-system, BlinkMacSystemFont, Ubuntu, sans-serif; fill: ${c.text}; }
    .bold { font-weight: 700; }
    .rank-text { font: 800 22px 'Segoe UI', -apple-system, BlinkMacSystemFont, Ubuntu, sans-serif; fill: ${c.text}; }
  </style>
  <rect x="0" y="0" width="450" height="190" rx="6" fill="${c.bg}" />
  <text x="24" y="34" class="header">${escapeXml(stats.displayName)}'s GitHub Stats</text>
  ${rowsMarkup}
  <g transform="translate(366, 108)">
    <circle cx="0" cy="0" r="${radius}" stroke="${c.ringTrack}" stroke-width="6" fill="none" />
    <circle cx="0" cy="0" r="${radius}" stroke="${c.ring}" stroke-width="6" fill="none"
      stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${dashOffset}"
      stroke-linecap="round" transform="rotate(-90)" />
    <text x="0" y="7" text-anchor="middle" class="rank-text">${rank.grade}</text>
  </g>
</svg>
`;
}

function renderTopLangsSvg(stats, mode) {
  const c = THEMES[mode];
  const width = 330;
  const barX = 20;
  const barW = width - 40;
  const langs = stats.topLangs;
  const rowCount = Math.ceil(langs.length / 2);
  const height = 56 + rowCount * 24;

  let cursor = 0;
  const barSegments = langs
    .map((l) => {
      const segW = (l.pct / 100) * barW;
      const x = cursor;
      cursor += segW;
      return `<rect x="${(barX + x).toFixed(2)}" y="20" width="${Math.max(segW, 1).toFixed(2)}" height="9" fill="${escapeXml(l.color)}" />`;
    })
    .join("\n      ");

  const legendItems = langs
    .map((l, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = 20 + col * 150;
      const y = 52 + row * 24;
      return `
    <g transform="translate(${x}, ${y})">
      <circle cx="5" cy="5" r="5" fill="${escapeXml(l.color)}" />
      <text x="16" y="9" class="lang">${escapeXml(l.name)} <tspan class="pct">${l.pct.toFixed(1)}%</tspan></text>
    </g>`;
    })
    .join("");

  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Top Languages">
  <style>
    .lang { font: 500 12px 'Segoe UI', -apple-system, BlinkMacSystemFont, Ubuntu, sans-serif; fill: ${c.text}; }
    .pct { font-weight: 400; fill: ${c.muted}; }
  </style>
  <rect x="0" y="0" width="${width}" height="${height}" rx="6" fill="${c.bg}" />
  <defs>
    <clipPath id="lang-bar-clip">
      <rect x="${barX}" y="20" width="${barW}" height="9" rx="4.5" />
    </clipPath>
  </defs>
  <rect x="${barX}" y="20" width="${barW}" height="9" rx="4.5" fill="${c.barTrack}" />
  <g clip-path="url(#lang-bar-clip)">
      ${barSegments}
  </g>
  ${legendItems}
</svg>
`;
}

const stats = await fetchStats(USERNAME);
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "github-stats.svg"), renderStatsSvg(stats, "light"), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "github-stats-dark.svg"), renderStatsSvg(stats, "dark"), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "top-langs.svg"), renderTopLangsSvg(stats, "light"), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "top-langs-dark.svg"), renderTopLangsSvg(stats, "dark"), "utf8");

console.log(
  JSON.stringify(
    {
      user: stats.login,
      stars: stats.totalStars,
      commits: stats.commits,
      prs: stats.prs,
      issues: stats.issues,
      contributedTo: stats.contributedTo,
      topLangs: stats.topLangs.map((l) => `${l.name} ${l.pct.toFixed(1)}%`),
    },
    null,
    2
  )
);
