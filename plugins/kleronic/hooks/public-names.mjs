// Names already known to be public, so asking npm or OSV about one says nothing about anyone's private packages: the packages
// Kleronic tracks (choices.json) and those below. Exact names only. A scope being public says nothing about a name in it: a
// company can keep its own @types/acme-internal on its own registry. Each was on public npm when it was added (22 Dec).
import { readFileSync } from 'node:fs';

const words = (s) => new Set(s.trim().split(/\s+/));
export const PUBLIC_PACKAGES = words(`react react-dom next typescript vite vitest eslint prettier tailwindcss postcss autoprefixer lodash axios express zod hono jest webpack webpack-cli rollup esbuild
  tsx ts-node tsup nodemon pnpm yarn npm bun turbo nx lerna husky lint-staged rimraf cross-env dotenv dotenv-cli concurrently chalk commander date-fns dayjs uuid nanoid clsx tailwind-merge
  class-variance-authority lucide-react framer-motion motion zustand jotai redux react-redux react-router react-router-dom react-hook-form swr recharts d3 three chart.js expo expo-router
  react-native react-native-reanimated react-native-gesture-handler react-native-screens react-native-safe-area-context react-native-svg react-native-web nativewind create-vite
  create-next-app create-expo-app create-react-app create-remix create-astro create-svelte create-t3-app create-turbo create-hono create-vue create-nuxt create-react-router degit tiged giget
  shadcn serve http-server wrangler vercel netlify-cli eas-cli firebase-tools sharp ws cors body-parser mongoose pg mysql2 sqlite3 better-sqlite3 prisma drizzle-orm drizzle-kit knex
  playwright cypress puppeteer cheerio storybook svelte vue nuxt astro solid-js preact rxjs tslib immer ramda moment jsdom happy-dom glob fs-extra minimist yargs inquirer ora semver debug pino
  winston morgan helmet jsonwebtoken bcrypt bcryptjs multer socket.io socket.io-client npm-check-updates node-fetch undici execa zx sass globals
  @types/node @types/react @types/react-dom @types/express @types/jest @types/lodash @types/cors @types/bun @types/uuid @types/ws @types/pg
  @types/three @types/d3 @types/mocha @types/bcrypt @types/bcryptjs @types/jsonwebtoken @types/multer @types/nodemailer @types/supertest
  @types/better-sqlite3 @types/react-native @types/body-parser @types/cookie-parser @types/passport @types/estree @types/google.maps @types/chrome
  @types/yargs @types/fs-extra @types/semver @types/js-yaml @types/mdx @radix-ui/react-slot @radix-ui/react-dialog @radix-ui/react-dropdown-menu
  @radix-ui/react-label @radix-ui/react-select @radix-ui/react-tabs @radix-ui/react-tooltip @radix-ui/react-popover @radix-ui/react-toast
  @radix-ui/react-switch @radix-ui/react-checkbox @radix-ui/react-avatar @radix-ui/react-separator @radix-ui/react-accordion
  @radix-ui/react-scroll-area @radix-ui/react-progress @radix-ui/react-slider @radix-ui/react-radio-group @radix-ui/react-icons @tanstack/react-query
  @tanstack/react-query-devtools @tanstack/react-table @tanstack/react-router @tanstack/react-form @tanstack/react-virtual @tanstack/react-start
  @tanstack/router-plugin @vitejs/plugin-react @vitejs/plugin-react-swc @vitejs/plugin-vue @vitest/ui @vitest/coverage-v8 @testing-library/react
  @testing-library/jest-dom @testing-library/user-event @testing-library/dom @testing-library/react-native @playwright/test @typescript-eslint/parser
  @typescript-eslint/eslint-plugin @eslint/js @eslint/eslintrc @babel/core @babel/preset-env @babel/preset-react @babel/preset-typescript
  @babel/runtime @rollup/plugin-node-resolve @rollup/plugin-commonjs @rollup/plugin-typescript @swc/core @tailwindcss/vite @tailwindcss/postcss
  @tailwindcss/typography @tailwindcss/forms @hookform/resolvers @headlessui/react @heroicons/react @emotion/react @emotion/styled @mui/material
  @mui/icons-material @reduxjs/toolkit @floating-ui/react @dnd-kit/core @dnd-kit/sortable @dnd-kit/utilities @react-navigation/native
  @react-navigation/native-stack @react-navigation/bottom-tabs @react-native-async-storage/async-storage @react-native-community/netinfo
  @expo/vector-icons @shopify/flash-list @trpc/server @trpc/client @trpc/react-query @hono/node-server @hono/zod-validator @fastify/cors @nestjs/core
  @nestjs/common @nestjs/cli @nestjs/platform-express @sveltejs/kit @sveltejs/adapter-auto @astrojs/react @astrojs/check @modelcontextprotocol/sdk
  @modelcontextprotocol/inspector @changesets/cli @commitlint/cli @commitlint/config-conventional @storybook/react @tsconfig/node20 @biomejs/biome
  @prisma/client @next/mdx @angular/core @angular/cli @opentelemetry/api @graphql-codegen/cli @octokit/rest`);

let tracked;
const choices = () => (tracked ??= JSON.parse(readFileSync(new URL('./choices.json', import.meta.url), 'utf8')));
export const isPublicName = (name) => Object.hasOwn(choices(), name) || PUBLIC_PACKAGES.has(name);
let best;
/** Whether it is one of the most downloaded packages of npm, or with `py` of PyPI (best-known.txt, scripts/plugin/best-known.mjs). Asked only
 *  where a name may be private, and only of what may be looked up: never what a typo is held against. */
export function isBestKnown(name, py = false) {
  best ??= readFileSync(new URL('./best-known.txt', import.meta.url), 'utf8').replace(/\r\n/g, '\n').split('[pypi]');
  return !/[\s[#]/.test(name) && best[py ? 1 : 0].includes(`\n${name}\n`);
}
/** All of them: where the right spelling of a mistyped name is looked for first. */
export const publicNames = () => [...new Set([...Object.keys(choices()), ...PUBLIC_PACKAGES])];
