/* eslint-disable no-console */

/**
 * Utilities for checking and updating API documentation and status messages
 */

import axios from 'axios';
import { writeFileSync, readFileSync, existsSync } from 'fs';
import { DEFAULT_HOST, ENDPOINTS, STATUS_MESSAGES } from './constants';
import { join } from 'path';
import { ApiStatusMessage, StatusMessage } from './types';

export interface ApiDocsInfo {
  title: string;
  description: string;
  version: string;
}

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion?: string;
  latestVersion?: string;
  downloadUrl?: string;
}

export interface StatusMessageDiff {
  added: ApiStatusMessage[];
  removed: ApiStatusMessage[];
  modified: Array<{
    status: string;
    old: ApiStatusMessage;
    new: ApiStatusMessage;
  }>;
  ignored?: IgnoredStatusMessageDiff[];
}

export type StatusMessageField = 'kategorie' | 'httpcode' | 'feld' | 'meldung';

export interface IgnoredStatusMessageDiff {
  status: string;
  field: StatusMessageField;
  /** Expected value in committed STATUS_MESSAGES (src/constants.ts) */
  expectedLocal: ApiStatusMessage[StatusMessageField];
  /** Known upstream API value to ignore */
  ignoredRemote: ApiStatusMessage[StatusMessageField];
  /** Why this upstream difference is intentionally ignored */
  reason: string;
}

/**
 * Known upstream API quirks intentionally ignored when comparing remote
 * status messages against committed STATUS_MESSAGES in src/constants.ts.
 */
export const IGNORED_STATUS_MESSAGE_DIFFS: readonly IgnoredStatusMessageDiff[] = [
  {
    status: 'evatr-0001',
    field: 'httpcode',
    expectedLocal: 200,
    ignoredRemote: undefined,
    reason: 'Upstream API omits httpcode for evatr-0001; local constants keep 200.',
  },
  {
    status: 'evatr-2008',
    field: 'meldung',
    expectedLocal:
      'Die angefragte USt-IdNr. ist zum Anfragezeitpunkt gültig. Für die qualifizierte Bestätigungsanfrage liegt eine Besonderheit vor. Für Rückfragen wenden Sie sich an das BZSt.',
    ignoredRemote:
      'Die angefragte USt-IdNr. ist zum Anfragezeitpunkt gültig. Für die qualifizierte Bestätigungsanfrage liegt einer Besonderheit vor. Für Rückfragen wenden Sie sich an das BZSt.',
    reason: 'Upstream API contains typo "einer Besonderheit" instead of "eine Besonderheit".',
  },
];

export interface ApiDocsDiff {
  versionChanged: boolean;
  currentVersion?: string;
  latestVersion?: string;
  pathsAdded: string[];
  pathsRemoved: string[];
  /** Concise unified-style summary lines for scanning in CI logs */
  summaryLines: string[];
}

export interface CheckAllOptions {
  /** When false, only report differences without persisting files to disk (default: true) */
  persist?: boolean;
  /**
   * CI mode: never persist files to disk, treat missing local api-docs as informational
   * (not a failing change), and return whether committed state differs.
   */
  ci?: boolean;
}

export interface CheckAllResult {
  hasChanges: boolean;
  apiDocs: UpdateCheckResult & { diff?: ApiDocsDiff };
  statusMessages: UpdateCheckResult & { diff?: StatusMessageDiff };
}

/**
 * API Update utilities for eVatR API
 */
export class EvatrApiUpdater {
  private static readonly API_DOCS_URL = DEFAULT_HOST + '/api-docs';
  private static readonly DOCS_DIR = './docs';

  /**
   * Convert committed STATUS_MESSAGES (constants.ts) into API payload shape
   */
  static committedStatusMessagesAsApi(): ApiStatusMessage[] {
    return Object.values(STATUS_MESSAGES).map((msg) => this.statusMessageToApi(msg));
  }

  /**
   * Map a local StatusMessage to the API's ApiStatusMessage shape
   */
  static statusMessageToApi(msg: StatusMessage): ApiStatusMessage {
    // Omit optional fields when absent so diffs show missing vs present clearly.
    return {
      status: msg.status,
      kategorie:
        msg.category === 'Result' ? 'Ergebnis' : msg.category === 'Error' ? 'Fehler' : 'Hinweis',
      meldung: msg.message,
      ...(msg.http !== undefined ? { httpcode: msg.http } : {}),
      ...(msg.field !== undefined ? { feld: msg.field } : {}),
    } as ApiStatusMessage;
  }

  /**
   * Check for new API documentation version
   */
  static async checkApiDocsUpdate(): Promise<UpdateCheckResult & { diff?: ApiDocsDiff }> {
    try {
      console.log('Checking for API documentation updates...');

      // Fetch current API docs
      const response = await axios.get(this.API_DOCS_URL);
      const apiDocs = response.data;

      const latestVersion = apiDocs.info?.version;
      if (!latestVersion) {
        throw new Error('Could not extract version from API docs');
      }

      // Check if we have a local version
      const localApiDocsPath = join(this.DOCS_DIR, 'api-docs.json');
      let currentVersion: string | undefined;
      let localDocs: Record<string, unknown> | undefined;

      if (existsSync(localApiDocsPath)) {
        try {
          localDocs = JSON.parse(readFileSync(localApiDocsPath, 'utf8'));
          currentVersion = (localDocs as { info?: { version?: string } }).info?.version;
        } catch (error) {
          console.warn('Could not read local API docs version:', error);
        }
      }

      const diff = this.compareApiDocs(localDocs, apiDocs, currentVersion, latestVersion);
      const hasPathChanges = diff.pathsAdded.length > 0 || diff.pathsRemoved.length > 0;
      const hasUpdate = !currentVersion || currentVersion !== latestVersion || hasPathChanges;

      return {
        hasUpdate,
        currentVersion,
        latestVersion,
        downloadUrl: this.API_DOCS_URL,
        diff,
      };
    } catch (error) {
      console.error('Error checking API docs update:', error);
      throw error;
    }
  }

  /**
   * Build a concise API docs change summary for CI logs
   */
  static compareApiDocs(
    localDocs: Record<string, unknown> | undefined,
    latestDocs: Record<string, unknown>,
    currentVersion?: string,
    latestVersion?: string
  ): ApiDocsDiff {
    const localPaths = new Set(Object.keys((localDocs?.paths as object) || {}));
    const latestPaths = new Set(Object.keys((latestDocs?.paths as object) || {}));

    // Only report path diffs when a local baseline exists; otherwise every
    // remote path would incorrectly look like an addition.
    const pathsAdded = localDocs ? [...latestPaths].filter((p) => !localPaths.has(p)).sort() : [];
    const pathsRemoved = localDocs ? [...localPaths].filter((p) => !latestPaths.has(p)).sort() : [];
    const versionChanged = Boolean(
      currentVersion && latestVersion && currentVersion !== latestVersion
    );

    const summaryLines: string[] = [];
    if (!localDocs) {
      summaryLines.push('No local docs/api-docs.json baseline (docs/ is gitignored).');
      summaryLines.push(`Remote OpenAPI version: ${latestVersion ?? 'unknown'}`);
      if (latestPaths.size > 0) {
        summaryLines.push(
          `Remote paths (${latestPaths.size}): ${[...latestPaths].sort().join(', ')}`
        );
      }
    } else if (versionChanged) {
      summaryLines.push(`Version: ${currentVersion} → ${latestVersion}`);
    } else {
      summaryLines.push(`Version unchanged: ${latestVersion}`);
    }

    if (pathsAdded.length > 0) {
      summaryLines.push(`Paths added (${pathsAdded.length}): ${pathsAdded.join(', ')}`);
    }
    if (pathsRemoved.length > 0) {
      summaryLines.push(`Paths removed (${pathsRemoved.length}): ${pathsRemoved.join(', ')}`);
    }
    if (localDocs && !versionChanged && pathsAdded.length === 0 && pathsRemoved.length === 0) {
      summaryLines.push('No path-level OpenAPI changes detected.');
    }

    return {
      versionChanged,
      currentVersion,
      latestVersion,
      pathsAdded,
      pathsRemoved,
      summaryLines,
    };
  }

  /**
   * Print API docs differences in a readable format
   */
  static printApiDocsDiff(diff: ApiDocsDiff): void {
    console.log('\n=== API Docs Differences ===');
    for (const line of diff.summaryLines) {
      console.log(`  ${line}`);
    }
  }

  /**
   * Download and save new API documentation
   */
  static async downloadApiDocs(): Promise<string> {
    try {
      console.log('Downloading latest API documentation...');

      const response = await axios.get(this.API_DOCS_URL);
      const apiDocs = response.data;

      const version = apiDocs.info?.version || 'unknown';
      const timestamp = new Date().toISOString().split('T')[0]; // YYYY-MM-DD

      // Save with version and date
      const filename = `api-docs-${version}-${timestamp}.json`;
      const filepath = join(this.DOCS_DIR, filename);

      writeFileSync(filepath, JSON.stringify(apiDocs, null, 2));

      console.log(`💾 API documentation saved to: ${filename}`);
      console.log(`🚧 Please review api-docs manually for any relevant changes.`);

      return filepath;
    } catch (error) {
      console.error('Error downloading API docs:', error);
      throw error;
    }
  }

  /**
   * Check for new status messages against committed STATUS_MESSAGES in constants.ts
   */
  static async checkStatusMessagesUpdate(): Promise<
    UpdateCheckResult & { diff?: StatusMessageDiff }
  > {
    try {
      console.log('Checking for status messages updates...');
      console.log('Baseline: committed STATUS_MESSAGES in src/constants.ts');

      // Fetch current status messages from API
      const response = await axios.get(ENDPOINTS.STATUS_MESSAGES);
      const latestMessages: ApiStatusMessage[] = response.data;

      // Compare against committed constants (source of truth in the repo)
      const currentMessages = this.committedStatusMessagesAsApi();

      // Compare messages
      const diff = this.compareStatusMessages(currentMessages, latestMessages);
      const hasUpdate =
        diff.added.length > 0 || diff.removed.length > 0 || diff.modified.length > 0;

      return {
        hasUpdate,
        currentVersion: `${currentMessages.length} messages`,
        latestVersion: `${latestMessages.length} messages`,
        downloadUrl: ENDPOINTS.STATUS_MESSAGES,
        diff,
      };
    } catch (error) {
      console.error('Error checking status messages update:', error);
      throw error;
    }
  }

  /**
   * Download and save new status messages
   */
  static async downloadStatusMessages(): Promise<string> {
    try {
      console.log('Downloading latest status messages...');

      const response = await axios.get(ENDPOINTS.STATUS_MESSAGES);
      const statusMessages: ApiStatusMessage[] = response.data;

      const timestamp = new Date().toISOString().split('T')[0]; // YYYY-MM-DD

      // Save with date
      const filename = `statusmeldungen-${timestamp}.json`;
      const filepath = join(this.DOCS_DIR, filename);

      writeFileSync(filepath, JSON.stringify(statusMessages, null, 2));

      // Also update the main statusmeldungen.json file
      const mainFilepath = join(this.DOCS_DIR, 'statusmeldungen.json');
      writeFileSync(mainFilepath, JSON.stringify(statusMessages, null, 2));

      console.log(`✅ Status messages saved to: ${filename}`);
      return filepath;
    } catch (error) {
      console.error('Error downloading status messages:', error);
      throw error;
    }
  }

  /**
   * Compare two sets of status messages and return differences
   */
  private static compareStatusMessages(
    current: ApiStatusMessage[],
    latest: ApiStatusMessage[],
    ignoredDiffs: readonly IgnoredStatusMessageDiff[] = IGNORED_STATUS_MESSAGE_DIFFS
  ): StatusMessageDiff {
    const currentMap = new Map(current.map((msg) => [msg.status, msg]));
    const latestMap = new Map(latest.map((msg) => [msg.status, msg]));

    const added: ApiStatusMessage[] = [];
    const removed: ApiStatusMessage[] = [];
    const modified: Array<{ status: string; old: ApiStatusMessage; new: ApiStatusMessage }> = [];
    const ignored: IgnoredStatusMessageDiff[] = [];

    // Find added and modified messages
    for (const [status, latestMsg] of latestMap) {
      const currentMsg = currentMap.get(status);
      if (!currentMsg) {
        added.push(latestMsg);
      } else {
        const matchedIgnored = this.findIgnoredFieldDiffs(currentMsg, latestMsg, ignoredDiffs);
        ignored.push(...matchedIgnored);
        if (!this.statusMessagesEqual(currentMsg, latestMsg, ignoredDiffs)) {
          modified.push({ status, old: currentMsg, new: latestMsg });
        }
      }
    }

    // Find removed messages
    for (const [status, currentMsg] of currentMap) {
      if (!latestMap.has(status)) {
        removed.push(currentMsg);
      }
    }

    return { added, removed, modified, ignored };
  }

  /**
   * Find all ignored field diff rules that matched between a local and remote status message
   */
  private static findIgnoredFieldDiffs(
    localMsg: ApiStatusMessage,
    remoteMsg: ApiStatusMessage,
    ignoredDiffs: readonly IgnoredStatusMessageDiff[] = IGNORED_STATUS_MESSAGE_DIFFS
  ): IgnoredStatusMessageDiff[] {
    const matched: IgnoredStatusMessageDiff[] = [];
    const keys: readonly StatusMessageField[] = ['kategorie', 'httpcode', 'feld', 'meldung'];
    for (const key of keys) {
      const left = localMsg[key];
      const right = remoteMsg[key];
      if (left === right) continue;
      const rule = ignoredDiffs.find(
        (r) =>
          r.status === localMsg.status &&
          r.field === key &&
          r.expectedLocal === left &&
          r.ignoredRemote === right
      );
      if (rule) {
        matched.push(rule);
      }
    }
    return matched;
  }

  /**
   * Check whether a specific field difference matches an intentionally ignored upstream quirk
   */
  private static isIgnoredFieldDiff(
    status: string,
    field: StatusMessageField,
    localVal: ApiStatusMessage[StatusMessageField],
    remoteVal: ApiStatusMessage[StatusMessageField],
    ignoredDiffs: readonly IgnoredStatusMessageDiff[] = IGNORED_STATUS_MESSAGE_DIFFS
  ): boolean {
    return ignoredDiffs.some(
      (rule) =>
        rule.status === status &&
        rule.field === field &&
        rule.expectedLocal === localVal &&
        rule.ignoredRemote === remoteVal
    );
  }

  /**
   * Field-aware equality for status messages (ignores key order and configured upstream quirks)
   */
  private static statusMessagesEqual(
    a: ApiStatusMessage,
    b: ApiStatusMessage,
    ignoredDiffs: readonly IgnoredStatusMessageDiff[] = IGNORED_STATUS_MESSAGE_DIFFS
  ): boolean {
    if (a.status !== b.status) return false;
    const keys: readonly StatusMessageField[] = ['kategorie', 'httpcode', 'feld', 'meldung'];
    for (const key of keys) {
      const left = a[key];
      const right = b[key];
      if (left === undefined && right === undefined) continue;
      if (left === right) continue;
      if (this.isIgnoredFieldDiff(a.status, key, left, right, ignoredDiffs)) continue;
      return false;
    }
    return true;
  }

  /**
   * Format a field value for log output
   */
  private static formatFieldValue(value: unknown): string {
    if (value === undefined) return '<missing>';
    if (typeof value === 'string') return value;
    return String(value);
  }

  /**
   * Print status message differences in a readable format
   */
  static printStatusMessageDiff(diff: StatusMessageDiff): void {
    console.log('\n=== Status Messages Differences ===');
    console.log('(compared against committed STATUS_MESSAGES in src/constants.ts)');

    if (diff.added.length > 0) {
      console.log(`\n➕ Added (${diff.added.length}):`);
      diff.added.forEach((msg) => {
        console.log(`  ${msg.status}:`);
        console.log(`    kategorie: ${msg.kategorie}`);
        console.log(`    httpcode:  ${this.formatFieldValue(msg.httpcode)}`);
        console.log(`    feld:      ${this.formatFieldValue(msg.feld)}`);
        console.log(`    meldung:   ${msg.meldung}`);
      });
    }

    if (diff.removed.length > 0) {
      console.log(`\n➖ Removed (${diff.removed.length}):`);
      diff.removed.forEach((msg) => {
        console.log(`  ${msg.status}:`);
        console.log(`    kategorie: ${msg.kategorie}`);
        console.log(`    httpcode:  ${this.formatFieldValue(msg.httpcode)}`);
        console.log(`    feld:      ${this.formatFieldValue(msg.feld)}`);
        console.log(`    meldung:   ${msg.meldung}`);
      });
    }

    if (diff.modified.length > 0) {
      console.log(`\n🔄 Modified (${diff.modified.length}):`);
      diff.modified.forEach(({ status, old, new: newMsg }) => {
        console.log(`  ${status}:`);
        const keys = ['kategorie', 'httpcode', 'feld', 'meldung'] as const;
        for (const key of keys) {
          const oldVal = old[key];
          const newVal = newMsg[key];
          if (oldVal !== newVal && !this.isIgnoredFieldDiff(status, key, oldVal, newVal)) {
            console.log(`    ${key}:`);
            console.log(`      - ${this.formatFieldValue(oldVal)}`);
            console.log(`      + ${this.formatFieldValue(newVal)}`);
          }
        }
      });
    }

    if (diff.added.length === 0 && diff.removed.length === 0 && diff.modified.length === 0) {
      console.log('✅ No differences found');
    }

    if (diff.ignored && diff.ignored.length > 0) {
      this.printIgnoredStatusMessageDiffs(diff.ignored);
    }

    console.log('');
  }

  /**
   * Print intentionally ignored upstream status message differences
   */
  static printIgnoredStatusMessageDiffs(ignored: readonly IgnoredStatusMessageDiff[]): void {
    if (ignored.length === 0) return;
    console.log(`⏭️ Ignored known upstream status message differences (${ignored.length}):`);
    for (const item of ignored) {
      console.log(`  - ${item.status} (${item.field}): ${item.reason}`);
    }
  }

  /**
   * Update constants.ts file with new status messages
   */
  static async updateConstantsFile(statusMessages: StatusMessage[]): Promise<void> {
    try {
      console.log('Updating constants.ts with new status messages...');

      // Create the status messages object
      const statusMessagesObj = statusMessages.reduce(
        (acc, msg) => {
          acc[msg.status] = msg;
          return acc;
        },
        {} as Record<string, StatusMessage>
      );

      // Read current constants file
      const constantsPath = './src/constants.ts';
      const constantsContent = readFileSync(constantsPath, 'utf8');

      // Replace the STATUS_MESSAGES object
      const statusMessagesStr = JSON.stringify(statusMessagesObj, null, 2).replace(/"/g, "'");

      const newConstantsContent = constantsContent.replace(
        /export const STATUS_MESSAGES: Record<string, StatusMessage> = \{[\s\S]*?\};/,
        `export const STATUS_MESSAGES: Record<string, StatusMessage> = ${statusMessagesStr};`
      );

      writeFileSync(constantsPath, newConstantsContent);
      console.log('✅ Constants file updated');
    } catch (error) {
      console.error('Error updating constants file:', error);
      throw error;
    }
  }

  /**
   * Run complete update check and optionally persist updated files to disk
   */
  static async checkAndUpdateAll(options: CheckAllOptions = {}): Promise<CheckAllResult> {
    const persist = options.ci ? false : (options.persist ?? true);
    const ci = options.ci ?? false;

    console.log('🔍 Checking for eVatR API updates...\n');
    if (ci) {
      console.log('Mode: CI (compare against committed repo state, do not persist files)\n');
    }

    try {
      // Check API docs
      const apiDocsResult = await this.checkApiDocsUpdate();
      // In CI without a local baseline, missing docs/api-docs.json is expected
      // (docs/ is gitignored) — report version info but do not treat as a change.
      const apiDocsCountsAsChange = ci
        ? Boolean(apiDocsResult.currentVersion && apiDocsResult.hasUpdate)
        : apiDocsResult.hasUpdate;

      if (apiDocsCountsAsChange) {
        if (
          apiDocsResult.currentVersion &&
          apiDocsResult.currentVersion === apiDocsResult.latestVersion
        ) {
          console.log(
            `🔄 API docs OpenAPI paths changed (version unchanged: ${apiDocsResult.latestVersion})`
          );
        } else {
          console.log(
            `🔄 API docs update available: ${apiDocsResult.currentVersion ?? '(none)'} → ${apiDocsResult.latestVersion}`
          );
        }
        if (apiDocsResult.diff) {
          this.printApiDocsDiff(apiDocsResult.diff);
        }
        if (persist) {
          await this.downloadApiDocs();
        }
      } else if (!apiDocsResult.currentVersion) {
        console.log('📄 API docs: no local baseline to compare (docs/ is gitignored)');
        console.log(`   Remote OpenAPI version: ${apiDocsResult.latestVersion}`);
        if (apiDocsResult.diff) {
          this.printApiDocsDiff(apiDocsResult.diff);
        }
      } else {
        console.log('📄 API docs are up to date');
        if (apiDocsResult.diff) {
          this.printApiDocsDiff(apiDocsResult.diff);
        }
      }

      // Check status messages against committed constants
      const statusResult = await this.checkStatusMessagesUpdate();
      if (statusResult.hasUpdate && statusResult.diff) {
        console.log(
          `📋 Status Messages update available: ${statusResult.currentVersion} → ${statusResult.latestVersion}`
        );
        this.printStatusMessageDiff(statusResult.diff);

        if (persist) {
          const filepath = await this.downloadStatusMessages();
          console.log(
            '\n❓ Would you like to update the constants.ts file with the new status messages?'
          );
          console.log(
            '   You can run: EvatrApiUpdater.updateConstantsFromFile("' + filepath + '")'
          );
        }
      } else {
        console.log('📋 Status Messages are up to date');
        if (statusResult.diff?.ignored && statusResult.diff.ignored.length > 0) {
          this.printIgnoredStatusMessageDiffs(statusResult.diff.ignored);
        }
      }

      const hasChanges = apiDocsCountsAsChange || statusResult.hasUpdate;
      if (hasChanges) {
        console.log('\n⚠️ Changes detected versus committed repo state. Review the diff above.');
        if (ci) {
          console.log(
            '🔧 Update src/constants.ts (and review OpenAPI changes) if the remote changes should be adopted.'
          );
        }
      } else {
        console.log('\n✅ No changes detected - everything is up to date');
      }

      return {
        hasChanges,
        apiDocs: apiDocsResult,
        statusMessages: statusResult,
      };
    } catch (error) {
      console.error('❌ Error during update check:', error);
      throw error;
    }
  }

  /**
   * Update constants from a downloaded status messages file
   */
  static async updateConstantsFromFile(filepath: string): Promise<void> {
    try {
      const apiStatusMessages: ApiStatusMessage[] = JSON.parse(readFileSync(filepath, 'utf8'));

      const statusMessages: StatusMessage[] = apiStatusMessages.map((msg) => ({
        status: msg.status,
        message: msg.meldung,
        category:
          msg.kategorie === 'Ergebnis' ? 'Result' : msg.kategorie === 'Fehler' ? 'Error' : 'Hint',
        ...(msg.httpcode !== undefined && { http: msg.httpcode }),
        ...(msg.feld !== undefined && { field: msg.feld }),
      }));

      await this.updateConstantsFile(statusMessages);
    } catch (error) {
      console.error('Error updating constants from file:', error);
      throw error;
    }
  }
}
