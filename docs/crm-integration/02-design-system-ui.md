# Design System & UI Configuration

## Current Setup
The internal Journey Builder UI is a **single static HTML file** with a custom token-based design system.

- No React, no Tailwind build pipeline, no component framework.
- UI styling is done via CSS variables (tokens) and a small set of semantic classes.
- Dark mode is supported via `[data-theme="dark"]` token overrides.

## File Locations
- Primary UI: `public/resource-ops.html`
- Design rules/token reference: `DESIGN_SYSTEM.md`
- Static pages: `public/index.html`, `public/guide.html`

## Code Patterns
### Tokens
Tokens are declared in `:root` (light default) and overridden in `[data-theme="dark"]`.

Examples:
- Typography: `--text-xs`, `--text-sm`, `--text-base`, `--text-lg`, `--text-xl`, `--text-2xl`
- Spacing: `--space-4`, `--space-8`, `--space-12`, `--space-16`, `--space-24`, `--space-32`
- Surfaces: `--surface-base`, `--surface-panel`, `--surface-card`, `--surface-input`
- Accent/state: `--accent-primary`, `--state-danger`, `--state-warning`, etc.

### Component conventions (from DESIGN_SYSTEM.md)
- Buttons: `.btn`, `.btn.primary`, `.btn.small`, `.btn.ghost`
- Tabs: `.tabBtn`, `.inspectTab` with `[aria-selected="true"]`
- Cards: `.stepCard`, `.templateCard`, `.threadItem`
- Forms: `.input`, `.select`, `.textarea`, `label`, `.help`
- Modals: `.modalOverlay`, `.modal`, `.modalHeader`, `.modalTitle`

### Resource Ops auth token storage
The Resource Ops UI expects a token in browser storage:
- `localStorage.auth_token` is used as `Authorization: Bearer <token>` for `POST /api/publish-journey`.

## Integration Points
- Publishing: `public/resource-ops.html` calls `POST /api/publish-journey`.
- Planned “DB sync” (currently commented): calls `/api/admin_resource_ops_sequences?token=<auth_token>`.
  - This endpoint is **not present** in this repo’s `api/` folder; it likely lives in the separate Next.js backend under `h2s-bundles-workspace/backend/`.

## Dependencies
- None beyond standard browser APIs.

## Credentials/Config Needed (formats only)
- Browser localStorage:
  - `localStorage.auth_token = "<RESOURCE_OPS_TOKEN>"`
