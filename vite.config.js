name: Deploy to GitHub Pages

Автоматический запуск при пуше в ветку main и возможность ручного запуска

on:
push:
branches: ["main"]
workflow_dispatch:

Права, необходимые для публикации артефакта в GitHub Pages

permissions:
contents: read
pages: write
id-token: write

Разрешаем только один активный деплой одновременно, не отменяя уже идущий

concurrency:
group: "pages"
cancel-in-progress: false

jobs:
build:
runs-on: ubuntu-latest
steps:
- name: Checkout repository
uses: actions/checkout@v4

  - name: Setup Node.js
    uses: actions/setup-node@v4
    with:
      node-version: "20"
      cache: "npm"

  - name: Setup GitHub Pages
    uses: actions/configure-pages@v5

  - name: Install dependencies
    run: npm ci

  - name: Build production bundle
    env:
      # Переменные окружения Vite подставляются на этапе сборки из GitHub Secrets
      VITE_SUPABASE_URL: ${{ secrets.VITE_SUPABASE_URL }}
      VITE_SUPABASE_ANON_KEY: ${{ secrets.VITE_SUPABASE_ANON_KEY }}
      VITE_GOOGLE_CLIENT_ID: ${{ secrets.VITE_GOOGLE_CLIENT_ID }}
    run: npm run build

  - name: Upload Pages artifact
    uses: actions/upload-pages-artifact@v3
    with:
      path: ./dist


deploy:
environment:
name: github-pages
url: ${{ steps.deployment.outputs.page_url }}
runs-on: ubuntu-latest
needs: build
steps:
- name: Deploy to GitHub Pages
id: deployment
uses: actions/deploy-pages@v4
