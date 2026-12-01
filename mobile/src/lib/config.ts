import { LOCAL_API } from "@/local/http";

import { resolveApiRoot, type ApiRoot } from "./apiRoot";

const isDev = typeof __DEV__ !== "undefined" && __DEV__;

/**
 * The app runs on its own by default: the local backend (src/local) answers the API in the app, with
 * no account and no server (.scratch/mobile-offline). A build made with EXPO_PUBLIC_USE_SERVER=1 and
 * both public values below talks to the FastAPI server instead, signed in with Clerk.
 */
const server = resolveApiRoot(process.env.EXPO_PUBLIC_API_BASE_URL, isDev);
const publishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim() || null;

export const usesServer = process.env.EXPO_PUBLIC_USE_SERVER === "1" && Boolean(publishableKey && server.root);

export const clerkPublishableKey = usesServer ? publishableKey : null;

export const apiRoot: ApiRoot = usesServer ? server : { root: LOCAL_API, error: null };
