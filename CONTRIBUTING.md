# Contributing

Bug reports and pull requests are welcome.

## Set up

```
npm install
npm test
```

Open the folder in VS Code, pick an example in *Run and Debug*, and press F5. The React and Next.js examples need their own `npm install`.

## Before a pull request

- `npm test` passes, and a fix or feature comes with a test.
- For changes to the hooks or the extension, also run the matching session in a real VS Code: `npm run test:vscode -- node` (or `react`, `next`, `webpack`). Windows only for now.
- The code in `src/hook.js` and `src/client.js` runs inside other people's programs. It must never throw, block, or change what the program does.
- The extension has no runtime dependencies. Please keep it that way.

## Clean room

Do not decompile, copy or look into the code of Console Ninja or other closed products for this project. Use only public documentation and your own ideas.

## Reporting a bug

Say which operating system, VS Code, Node.js and framework versions you use, and give the smallest code that shows the problem. Remove secrets from logs and screenshots first.
