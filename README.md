# Gemini Notebook & NotebookLM LaTeX Enhancer (Chrome Extension)

## Overview

A lightweight, offline-capable Manifest V3 Chrome extension for **Google Gemini Notebook** (`notebook.google.com`) and legacy **NotebookLM** (`notebooklm.google.com`).

> **Note on Native LaTeX Support:** Google introduced native LaTeX rendering in NotebookLM in October 2025 and rebranded the service to **Gemini Notebook** (`notebook.google.com`) in July/August 2026. Version `2.0.0` of this extension has been rebuilt to **safely coexist** with native rendering and add features Gemini Notebook still lacks out of the box.

## Features (v2.0.0)

* **Gemini Notebook & Legacy Domain Support:** Works on both `https://notebook.google.com/*` and `https://notebooklm.google.com/*`.
* **Chemistry & Units (`mhchem`):** Renders `\ce{...}` and `\pu{...}` expressions (both inside math delimiters and standalone, e.g. `\ce{2H2 + O2 -> 2H2O}`).
* **Click-to-Copy LaTeX:** Click any rendered equation (both natively rendered KaTeX formulas and extension-rendered formulas) to copy the raw LaTeX source to your clipboard (plus `copy-tex` support when copying text selections).
* **Safe Coexistence with Native Rendering:** Automatically skips already-rendered `.katex` / `<math>` / `mjx-container` elements, `<code>` / `<pre>` blocks, and `contenteditable` editors so typing or native equations are never broken.
* **Currency False-Positive Protection:** Uses Pandoc/GFM-style delimiter rules so prose like `Costs $5 and $10` is not misparsed as math.
* **Adaptive Dark & Light Mode Styling:** Uses CSS `color-mix()` highlighting by default so formulas stay readable in both Light Mode and Dark Mode (configurable via the extension popup).
* **Crash-Free Performance on Large Documents:** Replaces full-`body` synchronous re-renders with a debounced, time-sliced incremental queue (`requestIdleCallback`) and pauses the `MutationObserver` during DOM updates.
* **Self-Contained & Up-to-Date:** Bundles **KaTeX `v0.19.1`**, `mhchem`, `copy-tex`, and all `.woff2` fonts locally (no external CDNs).

## Installation (Load Unpacked)

All required KaTeX files and `.woff2` fonts are already bundled in the repository—no manual download needed.

1. Clone or download this repository.
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select the `notebooklm-latex-renderer` folder.
5. Open [Gemini Notebook](https://notebook.google.com/) and click the extension icon in the toolbar to configure options.

## Configuration

Click the extension toolbar icon to configure:

* **Master Toggle:** Enable or disable the extension on the fly.
* **Chemistry (`mhchem`):** Toggle `\ce{...}` and `\pu{...}` support.
* **Inline `$...$` Rendering:** Toggle single-dollar inline math (with currency protection).
* **Click-to-Copy:** Toggle copying raw LaTeX on click.
* **Formula Highlighting:** Choose between **Auto (Dark & Light Mode)**, **Off (Transparent)**, or a **Custom Accent Color**.

## Development & Tests

No build step is required. Run the automated parser, KaTeX integration, and manifest validation tests with Node.js (v20+):

```bash
node --test tests/parser.test.js
```

## Project Structure

```text
notebooklm-latex-renderer/
├── manifest.json         # Manifest V3 configuration (notebook.google.com & notebooklm.google.com)
├── math_parser.js        # Pure LaTeX/mhchem tokenizer with currency false-positive protection
├── content_script.js     # Incremental time-sliced renderer, MutationObserver, Click-to-Copy
├── custom_styles.css     # Light/Dark-mode adaptive styling & copy toast
├── popup.html            # Extension settings UI
├── popup.js              # chrome.storage.sync bindings
├── icons/                # 16px, 48px, 128px PNG extension icons
├── katex/                # Bundled KaTeX v0.19.1 (JS, CSS, mhchem, copy-tex, woff2 fonts, LICENSE)
├── tests/
│   └── parser.test.js    # Unit, integration, manifest & large-document stress tests
└── LICENSE               # Project MIT License
```

## License

* This project is licensed under the **MIT License** — see [LICENSE](LICENSE).
* Bundles [KaTeX](https://katex.org/) (`v0.19.1`), also distributed under the MIT License — see [katex/LICENSE](katex/LICENSE).
