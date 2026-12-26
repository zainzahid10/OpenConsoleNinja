# OpenConsoleNinja

> **Beta.** Tested on Windows. Reports from macOS and Linux are very welcome.

See `console.log` values, errors and network requests next to the line of code that made them, while your app runs. Free, open source, and everything stays on your computer.

[![Watch the 35 second launch video](media/launch.jpg)](https://github.com/zainzahid10/OpenConsoleNinja/blob/main/media/launch.mp4)

*Watch the 35 second video (with sound).*

![Values next to the code, with coverage and the Log Viewer](media/node.png)

In a Next.js app, server and browser code side by side:

![A Next.js page with values from the server and the browser](media/next.png)

## Features

- **Inline values** for `console.log`, `info`, `debug`, `warn`, `error`, `table`, `dir` and `timeEnd`. Hover a line for the full value and the earlier ones.
- **Errors** next to the line that threw them, with the stack on hover.
- **Network requests** next to the line that made them: method, status, time, and the start of text bodies on hover (`fetch`, `XMLHttpRequest`, Node's `http`/`https`).
- **Logpoints**: see a value without editing your code. Select it and press `Ctrl+Alt+L`, or use VS Code's own *Add Logpoint...* with `text {expression}`.
- **Log Viewer** panel with filters, search, and a link to every line.
- **Code coverage** in the gutter for Node.js programs (off by default).
- **MCP server**, so AI agents can read your runtime values and errors.

No changes to your project, no build plugin, no account, no telemetry.

## Works with

| | Values, errors, network | Logpoints | Coverage |
|---|---|---|---|
| Node.js: CommonJS, ES modules, workers, child processes | yes | yes | yes |
| TypeScript: run by Node or `tsx`, or compiled with source maps | yes | yes | code run directly by Node |
| Vite (tested with React) | yes | yes | no |
| Next.js 16 with Turbopack, server and browser code | yes | yes | no |
| Next.js 16 with webpack, server and browser code | yes | server code only | no |

Tested on Windows with VS Code 1.151, Node.js 24, Vite 8, Next.js 16 and React 19. macOS, Linux, older versions, and other Vite frameworks such as Vue and Svelte have not been tested yet.

## Install

1. Download the `.vsix` file from the [Releases page](https://github.com/zainzahid10/OpenConsoleNinja/releases). (Or build it yourself: clone this repository and, in its folder, run `npm install` and `npm run package`.)
2. In VS Code, run *Extensions: Install from VSIX...* and pick the `.vsix` file.
3. Open a **new** terminal in VS Code and start your app there as usual.

To try it from source instead, open this folder in VS Code, pick an example in *Run and Debug* and press F5. The React and Next.js examples need `npm install` first.

## AI agents

Run *OpenConsoleNinja: Copy MCP Configuration for AI Tools* and paste the result into your tool. In VS Code 1.101 and later the server is also offered to the built-in chat. The two tools, `get_runtime_events` and `get_runtime_errors`, only read.

Whatever your app logs, including request and response bodies, can then be read by that agent and sent to its AI provider.

## Settings

| Setting | Default | |
|---|---|---|
| `openConsoleNinja.enabled` | `true` | Collect and show values |
| `openConsoleNinja.maxLength` | `100` | Longest text next to a line |
| `openConsoleNinja.showErrors` | `true` | Show errors inline |
| `openConsoleNinja.showNetwork` | `true` | Show requests inline |
| `openConsoleNinja.codeCoverage` | `false` | Mark lines that have run |

## Limits

- Only programs started from a VS Code terminal opened after the extension. Not programs started with the F5 debugger or the Output panel.
- Adding or removing a logpoint in browser code reloads the page.
- A Node.js logpoint sees what a debugger would: a variable that the surrounding function never uses can be "not defined" there.
- In React's StrictMode, components render twice, so their counts double.
- A busy line shows at most about 20 values per 100 ms. The count and the last value stay right.
- While a file has unsaved changes, new values for it appear only in the Log Viewer.
- Not covered: Next.js edge runtime and middleware, pages with a strict Content Security Policy, Vite over HTTP/2, a custom `root` or `base` in the Vite configuration.
- The browser's own DevTools may name `client.js` as the source of a log.

## Privacy

Values are kept in a temporary folder that is removed when the VS Code window closes, or after a crash the next time a window opens. Nothing is sent to the internet. Pages talk only to your own dev server, with a random token.

## How it works

- [src/extension.js](src/extension.js) sets `NODE_OPTIONS` in new terminals, so Node loads [src/hook.js](src/hook.js) before your program.
- `hook.js` wraps `console` and the network functions, finds the calling line through source maps ([src/maps.js](src/maps.js)), and writes events to the temporary folder. The extension reads them and draws.
- Node logpoints are breakpoints whose condition records the value and then answers "false", so the program never stops.
- In Vite and Next.js dev servers, [src/web.js](src/web.js) adds [src/client.js](src/client.js) to the pages.

## Tests

- `npm install`, then `npm test` for the unit tests.
- `npm run test:vscode -- node` (or `react`, `next`, `webpack`) runs a whole session in the installed VS Code with an empty profile. Windows only for now.

See [CONTRIBUTING.md](CONTRIBUTING.md) to help.

## Not affiliated

OpenConsoleNinja is an independent project. It is not made by, affiliated with or endorsed by Wallaby.js or Console Ninja, and contains none of their code.

## License

[MIT](LICENSE)
