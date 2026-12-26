# Changelog

## [0.4.0](https://github.com/thgilciffart/pi-qol/compare/v0.3.0...v0.4.0) (2026-12-26)


### Features

* add Claude Code-style task list and RPC host integration ([5e7d04d](https://github.com/thgilciffart/pi-qol/commit/5e7d04d94b6c6e023ef163b255c34a5636514582))
* add inline MathJax typesetting with modes and height ([ea34ff4](https://github.com/thgilciffart/pi-qol/commit/ea34ff447823564034b84c1e99a77beeba3d3a78))
* add opt-in reply suggestions with configurable model, effort and prompt ([882171a](https://github.com/thgilciffart/pi-qol/commit/882171a9b80cb744af80d3f3b8663908e8a9884b))
* clean up side chats when main threads are deleted ([cbc12df](https://github.com/thgilciffart/pi-qol/commit/cbc12df1de2177a06252d54e1b98394f5802fbac))
* code block cards with line numbers, copy button, and Typst ([111e53b](https://github.com/thgilciffart/pi-qol/commit/111e53b01022ac1e02651ea05d5b1891e75993fe))
* Codex-style sidebar polish, side-chat tools, cross-thread bridge, and navigation ([51e1477](https://github.com/thgilciffart/pi-qol/commit/51e1477ed685a1bd14ca5f290c3d7045392655ad))
* Enter in search leaves the chat scrolled to that spot ([92c8d36](https://github.com/thgilciffart/pi-qol/commit/92c8d367f4e6084955f49853ca4147857d238629))
* prefer modern search tools and block shell grep in Pi ([8703765](https://github.com/thgilciffart/pi-qol/commit/870376505ddf2496d5bb8736f07132efd874494f))
* preview files beside the chat ([a819d42](https://github.com/thgilciffart/pi-qol/commit/a819d42ee09c79dcfa849adcece027185a78541e))
* prompt Pi to track multi-step requests and use fd for file discovery ([723b306](https://github.com/thgilciffart/pi-qol/commit/723b30652034b67a89c024e2753d87bd8017544a))
* render framed code blocks with shell highlighting ([9a5dc8b](https://github.com/thgilciffart/pi-qol/commit/9a5dc8b9c9064206293364035d2eaad7fa07b071))
* render rich Markdown and language icons in Pi 0.4.0 ([f8c7442](https://github.com/thgilciffart/pi-qol/commit/f8c744257613a5f056275d965333a52b4e451bcf))
* rewrite simple Bash grep commands to ripgrep in Pi ([e0bd1f8](https://github.com/thgilciffart/pi-qol/commit/e0bd1f82c716df14249f0650b4bf70aabfd981bf))
* scale Kitty headings and default to text rendering in Pi 0.5.0 ([2e3ede0](https://github.com/thgilciffart/pi-qol/commit/2e3ede0fb27af05d0242428801b287eee086bfe1))
* session search, message jumps, and trimming in /tree ([5e7867f](https://github.com/thgilciffart/pi-qol/commit/5e7867f64578c371b7cf277aed9fad1bd0f74657))
* show elapsed time and the interrupt key in Pi’s working indicator ([6a22e58](https://github.com/thgilciffart/pi-qol/commit/6a22e58c057078731757ead10b51b4372fc3a577))
* tabbed sidebar with Markdown preview, selection copy, and side chats ([415e398](https://github.com/thgilciffart/pi-qol/commit/415e398d33f4fe1867d96ea9384272f8d7e87532))
* **tasks:** add live activity header, token counter, and group headers ([bf49b7b](https://github.com/thgilciffart/pi-qol/commit/bf49b7b752546632316b4b1602834bc0de71780e))


### Fixes

* isolate TUI code-block/trim hooks and share sidebar dock with left peers ([42567c2](https://github.com/thgilciffart/pi-qol/commit/42567c2553810970aa54e2dd85cc5b5ffcdfd89f))
* omit trailing zero units from elapsed time ([1e09c68](https://github.com/thgilciffart/pi-qol/commit/1e09c68e5d80771139f36e95954f9bd71b4405af))
* preserve prompt cache prefixes across task and goal updates ([9268236](https://github.com/thgilciffart/pi-qol/commit/9268236f984620253a021ecd8694fcc40db5b59f))
* restore cleared autocomplete suggestions without another request ([4d64052](https://github.com/thgilciffart/pi-qol/commit/4d640528a28228f090b66603b7091e3fc3689075))
* save ephemeral chats into an existing session directory ([e61bf13](https://github.com/thgilciffart/pi-qol/commit/e61bf13796ef443bff33950c4bcf9047f5f413cd))
* show elapsed time after Working for and parenthesize the interrupt hint ([d858fe6](https://github.com/thgilciffart/pi-qol/commit/d858fe6f95b973f29d502b6d300160e15ea0b99e))
* supersample display LaTeX for smoother anti-aliasing ([6f60243](https://github.com/thgilciffart/pi-qol/commit/6f6024393e751b8b6088110108c667eb3f1eddf9))
* **tasks:** reserve task tracking for long-running multi-phase work ([ea1a64f](https://github.com/thgilciffart/pi-qol/commit/ea1a64f2dd9c6c40d1e311fd787bafbe689ca786))
* tighten Kitty heading spacing and keep language icons on one row in Pi 0.5.1 ([b5b448f](https://github.com/thgilciffart/pi-qol/commit/b5b448f11706cb219735d02071a9d513ced15d14))
* use display-style inline LaTeX for readable fractions and limits ([421fc75](https://github.com/thgilciffart/pi-qol/commit/421fc754e0ff690f4db1f076cb1b3f2c66b08d24))

## [0.3.0](https://github.com/thgilciffart/pi-qol/compare/v0.2.1...v0.3.0) (2026-11-18)


### Features

* add temporary exports and configurable response metrics ([a35da29](https://github.com/thgilciffart/pi-qol/commit/a35da290ce52560c81fca8fb8395f29cdafd71c3))
* show per-turn input and elapsed working time ([d826d80](https://github.com/thgilciffart/pi-qol/commit/d826d8067d63316a8425ac42b8724d1c20703558))

## [0.2.1](https://github.com/thgilciffart/pi-qol/compare/v0.2.0...v0.2.1) (2026-11-18)


### Fixes

* **ci:** automate version bumps and release notes ([913f28b](https://github.com/thgilciffart/pi-qol/commit/913f28b8b49d68657f602f782f345edbd15032e2))

## 0.2.0

- Add tabbed `/qol` settings and feature toggles.
- Add the `ask_user` exposure setting and simplify RPC dialogs.
