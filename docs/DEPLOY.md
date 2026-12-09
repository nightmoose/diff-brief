# Deploy Diff Brief on AWS Amplify

Live: https://main.dpyqq35ltjl69.amplifyapp.com

Diff Brief is a static Vite site: no backend, no database, no sign-in, no integrations.

## Amplify Hosting, manual deploy (what the live site uses)

```bash
npm ci && npm run build
# zip the contents of dist/ into dist.zip, then:
aws amplify create-app --name diff-brief --platform WEB
aws amplify create-branch --app-id <appId> --branch-name main --stage PRODUCTION --no-enable-auto-build
aws amplify create-deployment --app-id <appId> --branch-name main
curl -X PUT -H 'Content-Type: application/zip' --data-binary @dist.zip "<zipUploadUrl>"
aws amplify start-deployment --app-id <appId> --branch-name main --job-id <jobId>
```

This path needs no service role and no IAM changes. A manual deploy runs no build minutes, and Amplify Hosting does not deliver logs to CloudWatch unless asked.

## Amplify Gen 3 CLI (optional)

`amplify.jsonc` is a valid Gen 3 config (`npm ci`, `npm run build`, output `dist`, SPA fallback). To use it:

```bash
aws amplifygen3 app list
aws amplifygen3 create --name diff-brief   # creates its own IAM roles: the caller needs iam:GetRole/CreateRole on Amplify-diff-brief-*
aws amplifygen3 deploy                     # preview; add -e production only on purpose
```
