# Deploy Diff Brief on Amplify Gen 3

Static Vite site. No backend. `amplify.jsonc` is already in the repo (`name`: `diff-brief`, `output_directory`: `dist`, `spa_fallback`: `/index.html`).

```bash
aws amplifygen3 app list
aws amplifygen3 create --name diff-brief
npm run build
aws amplifygen3 deploy
```

`create` keeps the existing `amplify.jsonc`. `deploy` builds with `npm ci` and `npm run build` on the service and prints the preview URL. Production (`-e production`) is a separate, explicit step.
