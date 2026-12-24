#!/usr/bin/env ts-node

/**
 * CLI script to check for and download API updates
 */

import { EvatrApiUpdater } from '../src/api-updater';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];
  const ciMode = args.includes('--ci');

  try {
    switch (command) {
      case 'check': {
        const result = await EvatrApiUpdater.checkAndUpdateAll({
          ci: ciMode,
          persist: !ciMode,
        });
        if (ciMode) {
          if (result.hasChanges) {
            console.log('\n❌ CI check failed: changes detected versus committed repo state.');
            process.exit(1);
          }
          console.log('\n✅ CI check passed: no changes versus committed repo state.');
        }
        break;
      }

      case 'api-docs': {
        const apiResult = await EvatrApiUpdater.checkApiDocsUpdate();
        if (apiResult.hasUpdate) {
          console.log(
            `API Docs update available: ${apiResult.currentVersion ?? '(none)'} → ${apiResult.latestVersion}`
          );
          if (apiResult.diff) {
            EvatrApiUpdater.printApiDocsDiff(apiResult.diff);
          }
          await EvatrApiUpdater.downloadApiDocs();
        } else {
          console.log('API Docs are up to date');
        }
        break;
      }

      case 'status-messages': {
        const statusResult = await EvatrApiUpdater.checkStatusMessagesUpdate();
        if (statusResult.hasUpdate && statusResult.diff) {
          console.log(
            `Status Messages update available: ${statusResult.currentVersion} → ${statusResult.latestVersion}`
          );
          EvatrApiUpdater.printStatusMessageDiff(statusResult.diff);
          await EvatrApiUpdater.downloadStatusMessages();
        } else {
          console.log('Status Messages are up to date');
        }
        break;
      }

      case 'update-constants': {
        const filepath = args[1];
        if (!filepath) {
          console.error('Please provide the path to the status messages file');
          process.exit(1);
        }
        await EvatrApiUpdater.updateConstantsFromFile(filepath);
        break;
      }

      default:
        console.log(`
eVatR API Update Tool

Usage:
  npm run update:api check                    - Check for all updates (persists files to docs/ when found)
  npm run update:api check -- --ci            - CI mode: diff vs committed state, do not persist files, exit 1 on changes
  npm run update:api api-docs                 - Check and download API docs
  npm run update:api status-messages          - Check and download status messages
  npm run update:api update-constants <file>  - Update constants.ts from file

Examples:
  npm run update:api update-constants ./docs/statusmeldungen-${new Date().toISOString().substring(0, 10)}.json
        `);
        break;
    }
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}
