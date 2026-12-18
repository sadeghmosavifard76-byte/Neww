# Security Summary

**Reviewed Files**: 48 (server APIs, accounts & permissions, Supabase connector, frontend security & UI modules, Android WebView bridge, and environment template)  
**Issues Resolved**: 2 (defense-in-depth hardening on Android WebView file export bridge and Global Search action dispatch)

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Native Bridge Access Control | `app/src/main/java/com/example/ui/EmperorWebView.kt` | 142 | `saveTextFile` in `EmperorJsBridge` sanitized filenames but lacked the `isTrusted()` origin check and canonical directory prefix guard present on the biometric and settings bridge methods. | Medium | Fixed | Added `if (!isTrusted()) return`, stripped leading dots from filenames, and enforced canonical path confinement under `cacheDir/exports` before writing or sharing. |
| Search Action Authorization | `web/src/ui/globalSearch.js` | 135 | Result rows are filtered by role when rendered, but the click handler looked up items by ID without re-verifying role authorization at dispatch time. | Low | Fixed | Added `isSearchItemAllowed(item, role)` verification immediately inside the click handler before triggering any action or route navigation. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Dependency Audit | `bun.lock` | `bun audit` verified 262 packages with zero known vulnerabilities. |
| Password & Invite Hashing | `server/server.mjs`, `server/accounts.mjs` | Uses `crypto.scrypt` with random 16-byte salts, constant-time `crypto.timingSafeEqual`, dummy hash evaluation for unknown users, and SHA-256 hashed one-time invite/reset tokens. |
| Session & Token Boundary | `web/src/core/security.js`, `server/server.mjs` | Client stores bearer JWT strictly in memory (`#token` private field) and scrubs legacy storage keys; server validates active sessions, password versions, and revoked token IDs. |
| Server RBAC & Field Masking | `server/permissions.mjs`, `server/server.mjs` | Enforces 4-role (`admin`, `accountant`, `staff`, `viewer`) route matrix, strips financial margins for non-accounting roles, masks phone/address fields for `viewer`, and keeps admin/reset actions owner-only. |
| SSRF & Outbound Integrations | `server/supabaseCustomers.mjs`, `server/server.mjs` | Validates `SUPABASE_URL` to HTTPS (or literal localhost), blocks private/link-local/metadata IPs, disables HTTP redirects (`redirect: 'error'`), and keeps Supabase and Telefonchy tokens exclusively on the server. |
| Path Traversal & Prototype Safety | `server/server.mjs` | Normalizes and confines static web assets and server backups via `path.resolve` + `path.sep` + `fs.realpathSync`, rejects `..`/dotfiles/null bytes, and strips `__proto__`/`constructor`/`prototype` during JSON parsing. |
| Encrypted Backups & Audit Log | `server/server.mjs`, `server/auditLog.mjs` | Optional AES-256-GCM (`scrypt` KDF) backup encryption, `0o700`/`0o600` file modes, and append-only rotating JSONL audit log that scrubs secret keys and Bearer tokens. |
| CORS & HTTP Security Headers | `server/server.mjs`, `web/index.html` | Ignores wildcard `*` in `ALLOWED_ORIGINS`, enforces strict `Content-Security-Policy` (`script-src 'self'; style-src 'self'`), `nosniff`, `Referrer-Policy`, `COOP/CORP`, and HTTPS `HSTS`. |
| XSS, URLs & CSV Injection | `web/src/core/security.js` | Escapes HTML templates with `esc()`, restricts dynamic URLs via `safeUrl()` (`https`/`http`/`tel`/`sms`/`mailto`), blocks SVG data URLs via `safeImageDataUrl()`, and neutralizes Excel formula prefixes in `sanitizeCsvCell()`. |
| Android WebView Isolation | `app/src/main/java/com/example/ui/EmperorWebView.kt` | Disables `allowFileAccess`, disables mixed HTTP content, forces external domains out to system intents, and gates native JavaScript bridge operations behind `isTrusted()`. |

## PoC Verification

### 1. Android WebView File Export Bridge Origin & Path Confinement

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Origin & Canonical Path Confinement on Native Bridge |
| Impact | Medium |
| Affected File | `app/src/main/java/com/example/ui/EmperorWebView.kt:142` |
| Test Scenario | Call `EmperorAndroid.saveTextFile("..report.csv", "data", "text/csv")` when `currentPageUrl` is `http://untrusted.example/page.html` or blank |

#### How It Was Fixed
Added an `isTrusted()` origin gate (requiring `https` on either the configured `trustedHost` or `appassets.androidplatform.net`) plus leading-dot stripping and canonical base directory prefix verification inside `saveTextFile`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Call enters `EmperorJsBridge.saveTextFile` at `EmperorWebView.kt:142` | Native bridge method invoked |
| 2 | `if (!isTrusted()) return` evaluates `currentPageUrl` against `https` + trusted host at `EmperorWebView.kt:54-69` | Rejected immediately for untrusted/non-HTTPS origins |
| 3 | Even for trusted origins, `trimStart('.')` and `outFile.path.startsWith(baseCanonical.path + File.separator)` at `EmperorWebView.kt:146-152` confirm canonical containment inside `cacheDir/exports` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Untrusted origins cannot invoke `saveTextFile`, and exported filenames are strictly confined inside `cacheDir/exports`.

### 2. Global Search Action Dispatch Authorization

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Dispatch-Time Role Check |
| Impact | Low |
| Affected File | `web/src/ui/globalSearch.js:135` |
| Test Scenario | Modify a search button's `data-gs-id` attribute in DOM to `"settings-advanced-wipe"` while signed in as `viewer` and trigger click |

#### How It Was Fixed
Added an explicit `isSearchItemAllowed(item, role)` guard inside the click handler before adding to recent searches or invoking `go(ctx, item)`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Click listener reads `btn.dataset.gsId` (`"settings-advanced-wipe"`) at `web/src/ui/globalSearch.js:135` | Catalog item resolved |
| 2 | Guard checks `isSearchItemAllowed(item, role)` (`admin.roles` permission against `viewer` role) at `web/src/ui/globalSearch.js:136` | Returns `false` and exits cleanly |
| 3 | Recent history and target route navigation are skipped | **Handled Safely** |

#### Conclusion
**Fix Verified** - Client search dispatch enforces role permissions on every click in addition to list filtering and module/server guards.
