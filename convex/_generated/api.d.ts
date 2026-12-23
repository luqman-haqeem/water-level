/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";
import type * as crons from "../crons.js";
import type * as lib_alertLevel from "../lib/alertLevel.js";
import type * as lib_fetchWithRetry from "../lib/fetchWithRetry.js";
import type * as lib_r2 from "../lib/r2.js";
import type * as lib_retention from "../lib/retention.js";
import type * as lib_snapshotContract from "../lib/snapshotContract.js";
import type * as lib_stationRules from "../lib/stationRules.js";
import type * as standby_decide from "../standby/decide.js";
import type * as standby_publisher from "../standby/publisher.js";
import type * as sync_changeDetection from "../sync/changeDetection.js";
import type * as sync_jpsDate from "../sync/jpsDate.js";
import type * as sync_snapshotBuilder from "../sync/snapshotBuilder.js";

/**
 * A utility for referencing Convex functions in your app's API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
declare const fullApi: ApiFromModules<{
  crons: typeof crons;
  "lib/alertLevel": typeof lib_alertLevel;
  "lib/fetchWithRetry": typeof lib_fetchWithRetry;
  "lib/r2": typeof lib_r2;
  "lib/retention": typeof lib_retention;
  "lib/snapshotContract": typeof lib_snapshotContract;
  "lib/stationRules": typeof lib_stationRules;
  "standby/decide": typeof standby_decide;
  "standby/publisher": typeof standby_publisher;
  "sync/changeDetection": typeof sync_changeDetection;
  "sync/jpsDate": typeof sync_jpsDate;
  "sync/snapshotBuilder": typeof sync_snapshotBuilder;
}>;
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;
