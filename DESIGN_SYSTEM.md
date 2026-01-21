# Journey Builder Design System

## Design Tokens

### Typography
```css
--font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif
--font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, Courier New, monospace

/* Type Scale (6 sizes only) */
--text-xs: 11px
--text-sm: 12px
--text-base: 13px
--text-lg: 14px
--text-xl: 16px
--text-2xl: 20px

/* Weights (3 only) */
--weight-normal: 400
--weight-medium: 500
--weight-bold: 600

/* Line Heights (2 only) */
--leading-tight: 1.25
--leading-normal: 1.45
```

### Spacing Scale
```css
--space-4: 4px
--space-8: 8px
--space-12: 12px
--space-16: 16px
--space-24: 24px
--space-32: 32px
```

**Rule**: Use spacing tokens ONLY. No arbitrary values.

### Radius Scale
```css
--radius-sm: 8px
--radius-base: 12px
--radius-lg: 16px
```

### Borders
```css
--border-width: 1px
--border-color: rgba(255,255,255,0.10)
--border-color-strong: rgba(255,255,255,0.14)
```

### Surfaces
```css
--surface-base: #0b1220    /* Body background */
--surface-panel: #111a2b   /* Panels (Library, Timeline, Inspector) */
--surface-card: #0f1726    /* Cards, tabs, menu items */
--surface-input: #0d1420   /* Form inputs, textareas, selects */
```

### Text Colors
```css
--text-primary: rgba(255,255,255,0.92)    /* Primary text */
--text-secondary: rgba(255,255,255,0.70)  /* Secondary labels */
--text-tertiary: rgba(255,255,255,0.50)   /* Meta text, hints */
```

### State Colors
```css
--state-draft: #fbbf24      /* Draft changes indicator */
--state-active: #4da3ff     /* Active selections, primary actions */
--state-danger: #ef4444     /* Errors, destructive actions */
--state-success: #2ad17a    /* Success states */
--state-muted: rgba(255,255,255,0.28)  /* Disabled, muted */
```

---

## Component Inventory

### Buttons
- **Primary**: `.btn.primary` - Main actions (Publish, Save Draft, Next)
- **Secondary**: `.btn` - Standard actions (More, Add step, Cancel)
- **Small**: `.btn.small` - Compact contexts
- **Ghost**: `.btn.ghost` - Low-priority actions (Close)

**States**: 
- `:hover` - border-color transition
- `:disabled` - opacity: 0.40, cursor: not-allowed

### Chips / Badges
- **Base**: `.chip` - Non-clickable status indicators
- **Variants**: `.chip.ok`, `.chip.warn`, `.chip.bad`

**Usage**: Draft status, dry run indicator, publish state

### Tabs
- **Base**: `.tabBtn` - Library tabs
- **Active**: `[aria-selected="true"]` - Blue border, primary text
- **Inspector Tabs**: `.inspectTab` - Same pattern, smaller padding

### Cards
- **Step Card**: `.stepCard` - Timeline step cards
- **Template Card**: `.templateCard` - Wizard templates
- **Thread Item**: `.threadItem` - Customer preview thread

**Pattern**: All cards use `var(--surface-card)`, `var(--border-color)`, `var(--radius-base)`

### Menus
- **Dropdown Menu**: `.menu` - Top bar "More" menu
- **Card Menu**: `.cardMenu` - Step card kebab menu
- **Menu Items**: `.menuItem` / `.cardMenuItem` - Interactive menu rows

**Pattern**: Section titles (`.menuTitle`) use uppercase, tertiary color, bold

### Forms
- **Input**: `.input` - Text inputs
- **Select**: `.select` - Dropdowns
- **Textarea**: `.textarea` - Multi-line inputs
- **Label**: `label` - Form field labels
- **Help Text**: `.help` - Hints, descriptions

**Pattern**: All use `var(--surface-input)`, focus border darkens

### Panels
- **Panel**: `.panel` - Main containers (Library, Timeline, Inspector)
- **Panel Header**: `.panelHeader` - Title + optional meta
- **Panel Title**: `.panelTitle` - Heading

### Modals
- **Overlay**: `.modalOverlay` - Backdrop
- **Modal**: `.modal` - Dialog container
- **Modal Header**: `.modalHeader` - Title + close button
- **Modal Title**: `.modalTitle` - Large heading (--text-2xl)

---

## Typography Rules

### Hierarchy
1. **Modal Titles**: `--text-2xl` (20px), `--weight-bold`
2. **Panel Titles**: `--text-lg` (14px), `--weight-bold`
3. **Step Titles**: `--text-lg` (14px), `--weight-bold`
4. **Body / Form Inputs**: `--text-base` (13px), `--weight-normal`
5. **Labels**: `--text-sm` (12px), `--weight-bold`
6. **Meta / Help**: `--text-sm` (12px), `--weight-normal`, tertiary color
7. **Tiny Labels**: `--text-xs` (11px), `--weight-bold`, uppercase

### Capitalization
- **Sentence case** for all UI labels (e.g. "Customer preview", "Add step")
- **Uppercase** for menu section titles only (e.g. "MODE", "JOURNEY", "DATA")
- **Proper case** for customer-facing content in preview

---

## Spacing Rhythm

### Vertical Rhythm
- **Panel padding**: `var(--space-16)`
- **Panel header bottom margin**: `var(--space-16)`
- **Section spacing** (between field groups): `var(--space-16)`
- **Tight spacing** (within related items): `var(--space-12)`
- **Compact spacing** (label → input): `var(--space-8)`
- **Micro spacing** (inline gaps): `var(--space-4)`

### Layout Grid
```css
.workspace {
  grid-template-columns: 23% 53% 24%;
  gap: var(--space-16);
  padding: var(--space-16);
}
```

### Card Spacing
- **Card padding**: `var(--space-12)`
- **Card gap** (internal grid): `var(--space-8)`
- **Card margin-bottom**: `var(--space-12)`

---

## Copy Consistency

### Internal vs Customer-Facing
- **Internal labels** (operational):
  - "Internal summary (timeline label)"
  - "Resource reference"
  - "Time group"
  - "Dry run mode: No messages are sent"
  
- **Customer-facing** (preview):
  - "Customer preview" (not "Live preview")
  - Preview content uses homeowner-friendly language
  - CTA labels like "Open your guide"

### Tone
- Internal UI: Direct, operational (e.g. "Add step", "Declare winner")
- Customer preview: Friendly, helpful (e.g. "Here's your quick checklist")

---

## State System

### Draft Indicator
- Visible in top bar when changes exist
- "DRAFT CHANGES" (warn chip) or "UP TO DATE" (ok chip)
- Coupled with "Last published X ago" text

### Dry Run Badge
- Persistent badge in top bar when dry run is ON
- "DRY RUN" (warn chip)
- Tooltip: "Dry run mode: No messages are sent"

### Publish Gating
- Publish button disabled unless:
  1. No blocking validation issues
  2. Dry run is OFF
  3. Draft changes exist
- Opens confirmation modal showing change summary before publish

### Disabled States
- Buttons: `opacity: 0.40`, `cursor: not-allowed`
- Actions with validation issues show inline help text

---

## Usage Guidelines

### DO
✓ Use design tokens exclusively (no arbitrary values)
✓ Match component patterns exactly (padding, radius, borders)
✓ Maintain spacing rhythm (use --space-* values)
✓ Keep typography hierarchy consistent
✓ Label internal vs customer-facing content clearly

### DON'T
✗ Add one-off colors or spacing values
✗ Mix capitalization patterns (stick to sentence case)
✗ Create new button styles without documenting
✗ Use vague labels like "More" without clear menu items
✗ Hide critical state changes (dry run, draft, publish)

---

## File Location
**Single-file app**: `public/resource-ops.html`

All styles, markup, and JavaScript are embedded in one file. The design system is enforced via CSS custom properties at `:root` level.
