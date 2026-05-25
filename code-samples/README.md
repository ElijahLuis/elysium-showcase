# Code Samples

These are extracted from the Elysium Journal codebase to illustrate key architectural patterns. They're standalone illustrations — not runnable without the full project context.

- **[atomic-writes.ts](atomic-writes.ts)** — The atomic file write pattern used for all flat-file mutations. Ensures no reader ever sees a half-written file, even during power loss.

- **[mutex.ts](mutex.ts)** — Per-user async mutex that serializes concurrent API writes to the same user's data. Chain-based (no busy-wait), with timeout to prevent deadlock.

- **[crypto.ts](crypto.ts)** — AES-256-GCM encryption with versioned scrypt KDF. Demonstrates how to support key derivation parameter upgrades without breaking existing encrypted data.
