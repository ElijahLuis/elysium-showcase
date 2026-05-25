# Elysium Journal — Architecture Showcase

**Live:** [elysiumjournal.com](https://elysiumjournal.com)

Elysium Journal is a local-first, encrypted personal journaling app with a 173-mood emotional cartography engine. Data lives on your machine as git-mergeable flat files, SQLite is a rebuildable cache, and a weighted mood-detection system finds patterns across months and years of writing.

Built and shipped solo.

---

## Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16.2 (App Router) |
| Runtime | React 19.2 |
| Language | TypeScript 6 (strict) |
| Database | SQLite via better-sqlite3 (WAL mode) |
| Styling | Tailwind CSS v4 |
| Rich Text | Tiptap |
| 3D | Three.js / @react-three/fiber |
| Auth | JWT (HS256, sliding refresh) |
| Encryption | AES-256-GCM, scrypt KDF |
| PWA | Serwist + VAPID push |
| Email | Resend |
| Tests | Vitest + Playwright |

---

## Key Architectural Decisions

### 1. Flat files are truth, SQLite is a rebuildable cache

Canonical data is stored as Markdown entries (with YAML frontmatter) and JSON config files. SQLite is gitignored and auto-rebuilt on demand. This means:

- Multi-device sync via Git — each device creates entries with UUIDs, Git merges the text files
- No vendor lock-in — your data is always human-readable Markdown
- Disaster recovery is trivial — the flat files ARE the backup
- SQLite provides fast queries (FTS5 search, time-dimension aggregation) without being a single point of failure

```
data/
├── users.json
└── <user-uuid>/
    ├── entries/
    │   └── YYYY/
    │       └── YYYY-MM-DD__<uuid>.md
    ├── settings.json
    ├── custom-moods.json
    ├── crew.json
    ├── milestones.json
    ├── mood-feedback.json
    ├── learned-vocabulary.json
    └── growth-snapshots.json
```

### 2. Atomic mutexed writes

Every flat-file write follows: `.tmp` → fsync → rename → chmod 600 → directory fsync. Per-user mutexes prevent concurrent writes from corrupting state. Shared resources (like fragments) use a global mutex.

See: [`code-samples/atomic-writes.ts`](code-samples/atomic-writes.ts), [`code-samples/mutex.ts`](code-samples/mutex.ts)

### 3. AES-256-GCM encryption with versioned KDF

Entries are encrypted at rest with AES-256-GCM. The key is derived via scrypt with versioned parameters (allowing future hardening without breaking existing data). The encryption system:

- Encrypts title + body + moods as a JSON blob; IDs and timestamps remain plaintext for sorting
- Verifies the key can decrypt existing data before any destructive operation (like a cache rebuild)
- Supports KDF version migration without re-encrypting all entries at once

See: [`code-samples/crypto.ts`](code-samples/crypto.ts)

### 4. SQLite as a performance layer

The SQLite cache is tuned for this workload:

- WAL mode for concurrent reads during writes
- 64 MB page cache + 256 MB memory-mapped I/O
- Expression indexes on `created_at` substrings for time-dimension aggregation
- FTS5 for full-text search with manual sync (no triggers)
- Pre-computed word frequencies maintained incrementally
- Concurrency limiter (3 slots) prevents heavy queries from queueing unbounded
- Rebuild mutex with write queue (max 50 pending, 30s timeout)

### 5. Security model

- JWT auth with sliding refresh (3.5-day mark), CSRF origin validation on all mutations
- Account lockout: 10 failures/24h per email → 30-min lock (SQLite-backed)
- Rate limiting: tiered by route sensitivity (login, signup, password change all have dedicated limits)
- 1 MB body limit, parameterized SQL throughout, FTS5 query sanitization
- Stateless HMAC tokens for password reset (1h TTL, single-use)
- Production: Caddy reverse proxy with auto-TLS, fail2ban, key-only SSH

---

## Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                         BROWSER / CLIENT                            │
│                                                                     │
│  Server-Rendered Pages          Client Islands ('use client')       │
│  ┌──────────────────────────┐   ┌──────────────────────────────┐    │
│  │ /          Home+Hero     │   │ EntryForm  MoodPicker        │    │
│  │ /new       New entry     │   │ SearchBar  MoodSuggestion    │    │
│  │ /entry/[id]  View        │   │ CalendarView  MosaicTabs     │    │
│  │ /mosaic    Analytics     │   │ SettingsForm  ExportButton   │    │
│  │ /aether    3D scene      │   │ AetherScene  CouncilChamber │    │
│  │ /settings  Config        │   │ QuizShell   RealmAtlas      │    │
│  └───────────┬──────────────┘   └─────────────┬────────────────┘    │
└──────────────┼────────────────────────────────┼─────────────────────┘
               │                                │
               │ Direct lib/ calls              │ fetch('/api/...')
               │ (server components)            │ (client components)
               │                                │
┌──────────────┼────────────────────────────────┼────────────────────┐
│  NEXT.JS SERVER                               │                    │
│              ▼                                ▼                    │
│  ┌─────────────────────────┐    ┌─────────────────────────────┐    │
│  │  lib/ (Data Layer)      │    │  app/api/ (Route Handlers)  │    │
│  │  db.ts       singleton  │    │  /entries     CRUD + batch  │    │
│  │  entries.ts  CRUD+FTS   │◄───│  /moods       detection     │    │
│  │  moods.ts    detection  │    │  /settings    key-value     │    │
│  │  crypto.ts   AES-GCM    │    │  /auth        JWT + lockout │    │
│  │  flat-files.ts atomic   │    │  /reflections analytics     │    │
│  │  mutex.ts    per-user   │    │  /notifications push        │    │
│  └────────────┬────────────┘    └─────────────────────────────┘    │
└───────────────┼────────────────────────────────────────────────────┘
                ▼
┌───────────────────────────────┐      ┌────────────────────────────┐
│  SQLite (rebuildable cache)   │      │  Canonical Flat Files      │
│  WAL mode · FTS5 · indexes   │◄────►│  Markdown + JSON           │
│  Auto-rebuilds when stale    │      │  Atomic writes (.tmp→rename)│
└───────────────────────────────┘      └────────────────────────────┘
```

**Data flow:** Server components read directly from lib/ → SQLite. Client components write through API routes → flat files (canonical) → SQLite (write-through). The database can always be deleted and rebuilt from flat files.

---

## Mood System

173 built-in moods organized into 10 Realms — thematic emotional territories that give structure to how you feel:

| Realm | Theme |
|---|---|
| Abyss | Fear, Decline, Anxiety |
| Cavern | Envy & Resentment |
| Marsh | Disgust & Revulsion |
| Volcano | Passion & Intensity |
| Fault | Shame & Humiliation |
| Tundra | Sadness & Fatigue |
| Labyrinth | Curiosity & Wonder |
| Oasis | Joy & Warmth |
| Gallery | Nostalgia & Longing |
| Summit | Hope, Growth, Confidence |

Mood detection uses a weighted keyword engine with a user-facing correction loop that improves accuracy over time. Users confirm or dismiss suggestions, and the system learns word-mood correlations specific to their writing style.

---

## Screenshots

The app has evolved significantly. Here's a before/after spanning about a year of development:

| Jan 2025 | Feb 2026 |
|---|---|
| ![Jan 2025 - 1](screenshots/jan2025-1.jpg) | ![Feb 2026 - 1](screenshots/feb2026-1.jpg) |
| ![Jan 2025 - 2](screenshots/jan2025-2.jpg) | ![Feb 2026 - 2](screenshots/feb2026-2.jpg) |

---

## Analytics (Mosaic)

A 10-tab analytics surface computed from your journal entries:

- **Emotional Landscape** — mood/realm distribution, transitions, heatmaps
- **Inner Cast** — personified mood characters with narrative phrases
- **Realms** — realm map, transition routes, seasonal signals
- **Word Field** — top words with year filtering and exclusions
- **People** — tracked name mentions over time with trend classification
- **Rhythms** — entries by hour of day with circadian narrative
- **Seasons** — entries by month with seasonal arc narrative
- **Milestones** — streaks, records, achievements
- **Reflections** — longitudinal pattern engine across 7d/30d/90d/1y windows

All analytics computed server-side in a single optimized call with batch processing (500 entries/batch) and pre-computed word frequencies.

---

## What This Demonstrates

- **System design thinking** — choosing the right storage model for the problem (flat files for durability + portability, SQLite for query performance)
- **Security engineering** — encryption at rest, auth hardening, rate limiting, CSRF protection, not as afterthoughts but as architectural decisions
- **Data integrity** — atomic writes, mutexes, conflict detection, rebuild verification
- **Performance tuning** — WAL mode, expression indexes, memory-mapped I/O, batched processing, concurrency limiting
- **Product design** — 173 moods across 10 realms, adaptive vocabulary, longitudinal reflections, progressive onboarding
- **Solo shipping** — from architecture to deployment to production hardening, one person end-to-end

---

## About Me

I'm a full-stack engineer who came to software through seven years as a registered nurse (stroke center, school health, clinic management) and an MSN in Nursing Informatics. That clinical background informs how I think about software — tools should serve the people who actually use them, not just the people who spec them.

Looking for full-stack, AI engineering, or health-tech engineering roles.

**Contact:** [elysiumjournal.com](https://elysiumjournal.com) · [GitHub](https://github.com/ElijahLuis)
