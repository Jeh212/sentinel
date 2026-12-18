# TypeScript, Bun and OpenTUI React

Sentinel is written in TypeScript, runs on Bun, and renders its TUI with OpenTUI's React renderer. We rejected Node.js, which OpenTUI supports only on very recent versions behind an experimental FFI flag, and a different language such as Go with Bubble Tea. The main accepted risk is that OpenTUI is still `0.x` with changing APIs, so versions are pinned exactly and SSH, collection and Docker logic must not depend on the UI.
