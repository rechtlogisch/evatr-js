/**
 * Tests for EvatrApiUpdater
 */

import { EvatrApiUpdater } from './api-updater';
import axios from 'axios';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { StatusMessage } from './types';

// Mock axios
jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

// Mock fs module
jest.mock('fs');
const mockedReadFileSync = readFileSync as jest.MockedFunction<typeof readFileSync>;
const mockedWriteFileSync = writeFileSync as jest.MockedFunction<typeof writeFileSync>;
const mockedExistsSync = existsSync as jest.MockedFunction<typeof existsSync>;

describe('EvatrApiUpdater', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Ensure writeFileSync doesn't throw by default
    mockedWriteFileSync.mockImplementation(() => {});
  });

  describe('checkApiDocsUpdate', () => {
    it('should detect update when versions differ', async () => {
      const mockApiDocs = {
        info: {
          version: 'v:1.2.3.7-FINAL.727',
        },
      };

      const mockLocalDocs = {
        info: {
          version: 'v:1.2.3.6-FINAL.726',
        },
      };

      mockedAxios.get.mockResolvedValue({ data: mockApiDocs });
      mockedExistsSync.mockReturnValue(true);
      mockedReadFileSync.mockReturnValue(JSON.stringify(mockLocalDocs));

      const result = await EvatrApiUpdater.checkApiDocsUpdate();

      expect(result.hasUpdate).toBe(true);
      expect(result.currentVersion).toBe('v:1.2.3.6-FINAL.726');
      expect(result.latestVersion).toBe('v:1.2.3.7-FINAL.727');
    });

    it('should detect no update when versions are same', async () => {
      const mockApiDocs = {
        info: {
          version: 'v:1.2.3.6-FINAL.726',
        },
      };

      mockedAxios.get.mockResolvedValue({ data: mockApiDocs });
      mockedExistsSync.mockReturnValue(true);
      mockedReadFileSync.mockReturnValue(JSON.stringify(mockApiDocs));

      const result = await EvatrApiUpdater.checkApiDocsUpdate();

      expect(result.hasUpdate).toBe(false);
      expect(result.currentVersion).toBe('v:1.2.3.6-FINAL.726');
      expect(result.latestVersion).toBe('v:1.2.3.6-FINAL.726');
    });

    it('should detect update when version is same but OpenAPI paths change', async () => {
      const mockApiDocs = {
        info: { version: 'v:1.2.3.6-FINAL.726' },
        paths: { '/v1/abfrage': {}, '/v1/info/new': {} },
      };
      const mockLocalDocs = {
        info: { version: 'v:1.2.3.6-FINAL.726' },
        paths: { '/v1/abfrage': {} },
      };

      mockedAxios.get.mockResolvedValue({ data: mockApiDocs });
      mockedExistsSync.mockReturnValue(true);
      mockedReadFileSync.mockReturnValue(JSON.stringify(mockLocalDocs));

      const result = await EvatrApiUpdater.checkApiDocsUpdate();

      expect(result.hasUpdate).toBe(true);
      expect(result.diff?.versionChanged).toBe(false);
      expect(result.diff?.pathsAdded).toEqual(['/v1/info/new']);
    });

    it('should handle missing local file', async () => {
      const mockApiDocs = {
        info: {
          version: 'v:1.2.3.6-FINAL.726',
        },
      };

      mockedAxios.get.mockResolvedValue({ data: mockApiDocs });
      mockedExistsSync.mockReturnValue(false);

      const result = await EvatrApiUpdater.checkApiDocsUpdate();

      expect(result.hasUpdate).toBe(true);
      expect(result.currentVersion).toBeUndefined();
      expect(result.latestVersion).toBe('v:1.2.3.6-FINAL.726');
    });

    it('should throw error when version is missing from API docs', async () => {
      const mockApiDocs = {
        info: {},
      };

      mockedAxios.get.mockResolvedValue({ data: mockApiDocs });

      await expect(EvatrApiUpdater.checkApiDocsUpdate()).rejects.toThrow(
        'Could not extract version from API docs'
      );
    });
  });

  describe('downloadApiDocs', () => {
    it('should download and save API docs with timestamp', async () => {
      const mockApiDocs = {
        info: {
          version: 'v:1.2.3.6-FINAL.726',
        },
      };

      mockedAxios.get.mockResolvedValue({ data: mockApiDocs });

      // Mock Date to get consistent timestamp
      const mockDate = new Date('2025-08-03T20:30:00Z');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      jest.spyOn(global, 'Date').mockImplementation(() => mockDate as any);

      const result = await EvatrApiUpdater.downloadApiDocs();

      expect(mockedWriteFileSync).toHaveBeenCalledTimes(1);
      expect(result).toContain('api-docs-v:1.2.3.6-FINAL.726-2025-08-03.json');
    });

    it('should handle errors in downloadApiDocs', async () => {
      mockedAxios.get.mockRejectedValue(new Error('Network error'));

      await expect(EvatrApiUpdater.downloadApiDocs()).rejects.toThrow('Network error');
    });
  });

  describe('checkStatusMessagesUpdate', () => {
    it('should detect differences versus committed STATUS_MESSAGES', async () => {
      const committed = EvatrApiUpdater.committedStatusMessagesAsApi();
      const latestMessages = [
        ...committed,
        {
          status: 'evatr-9999',
          kategorie: 'Hinweis' as const,
          httpcode: 400,
          meldung: 'Brand new message',
        },
      ];

      mockedAxios.get.mockResolvedValue({ data: latestMessages });

      const result = await EvatrApiUpdater.checkStatusMessagesUpdate();

      expect(result.hasUpdate).toBe(true);
      expect(result.diff?.added).toHaveLength(1);
      expect(result.diff?.added[0].status).toBe('evatr-9999');
    });

    it('should detect no differences when remote matches committed constants', async () => {
      const messages = EvatrApiUpdater.committedStatusMessagesAsApi();

      mockedAxios.get.mockResolvedValue({ data: messages });

      const result = await EvatrApiUpdater.checkStatusMessagesUpdate();

      expect(result.hasUpdate).toBe(false);
      expect(result.diff?.added).toHaveLength(0);
      expect(result.diff?.removed).toHaveLength(0);
      expect(result.diff?.modified).toHaveLength(0);
    });

    it('should detect modified fields versus committed constants', async () => {
      const messages = EvatrApiUpdater.committedStatusMessagesAsApi().map((msg) =>
        msg.status === 'evatr-0000' ? { ...msg, meldung: 'Changed wording' } : msg
      );

      mockedAxios.get.mockResolvedValue({ data: messages });

      const result = await EvatrApiUpdater.checkStatusMessagesUpdate();

      expect(result.hasUpdate).toBe(true);
      expect(result.diff?.modified.some((m) => m.status === 'evatr-0000')).toBe(true);
    });

    it('should handle errors in checkStatusMessagesUpdate', async () => {
      mockedAxios.get.mockRejectedValue(new Error('Network error'));

      await expect(EvatrApiUpdater.checkStatusMessagesUpdate()).rejects.toThrow('Network error');
    });
  });

  describe('downloadStatusMessages', () => {
    it('should download and save status messages with timestamp', async () => {
      const mockMessages = [
        { status: 'evatr-0000', category: 'Ergebnis', http: 200, message: 'Valid' },
      ];

      mockedAxios.get.mockResolvedValue({ data: mockMessages });

      // Mock Date to get consistent timestamp
      const mockDate = new Date('2025-08-03T20:30:00Z');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      jest.spyOn(global, 'Date').mockImplementation(() => mockDate as any);

      const result = await EvatrApiUpdater.downloadStatusMessages();

      expect(mockedWriteFileSync).toHaveBeenCalledTimes(2);
      expect(result).toContain('statusmeldungen-2025-08-03.json');
    });

    it('should handle errors in downloadStatusMessages', async () => {
      mockedAxios.get.mockRejectedValue(new Error('Network error'));

      await expect(EvatrApiUpdater.downloadStatusMessages()).rejects.toThrow('Network error');
    });
  });

  describe('compareStatusMessages', () => {
    it('should detect added messages', () => {
      const current = [
        { status: 'evatr-0000', kategorie: 'Ergebnis', httpcode: 200, meldung: 'Valid' },
      ];

      const latest = [
        { status: 'evatr-0000', kategorie: 'Ergebnis', httpcode: 200, meldung: 'Valid' },
        { status: 'evatr-0001', kategorie: 'Hinweis', httpcode: 400, meldung: 'New' },
      ];

      // Access private method for testing
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const diff = (EvatrApiUpdater as any).compareStatusMessages(current, latest);

      expect(diff.added).toHaveLength(1);
      expect(diff.added[0].status).toBe('evatr-0001');
      expect(diff.removed).toHaveLength(0);
      expect(diff.modified).toHaveLength(0);
    });

    it('should detect removed messages', () => {
      const current = [
        { status: 'evatr-0000', kategorie: 'Ergebnis', httpcode: 200, meldung: 'Valid' },
        { status: 'evatr-0001', kategorie: 'Hinweis', httpcode: 400, meldung: 'Old' },
      ];

      const latest = [
        { status: 'evatr-0000', kategorie: 'Ergebnis', httpcode: 200, meldung: 'Valid' },
      ];

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const diff = (EvatrApiUpdater as any).compareStatusMessages(current, latest);

      expect(diff.added).toHaveLength(0);
      expect(diff.removed).toHaveLength(1);
      expect(diff.removed[0].status).toBe('evatr-0001');
      expect(diff.modified).toHaveLength(0);
    });

    it('should detect modified messages', () => {
      const current = [
        { status: 'evatr-0000', kategorie: 'Ergebnis', httpcode: 200, meldung: 'Old message' },
      ];

      const latest = [
        { status: 'evatr-0000', kategorie: 'Ergebnis', httpcode: 200, meldung: 'New message' },
      ];

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const diff = (EvatrApiUpdater as any).compareStatusMessages(current, latest);

      expect(diff.added).toHaveLength(0);
      expect(diff.removed).toHaveLength(0);
      expect(diff.modified).toHaveLength(1);
      expect(diff.modified[0].status).toBe('evatr-0000');
      expect(diff.modified[0].old.meldung).toBe('Old message');
      expect(diff.modified[0].new.meldung).toBe('New message');
    });

    it('should detect missing optional httpcode as a modification', () => {
      const current = [
        { status: 'evatr-0002', kategorie: 'Hinweis', httpcode: 400, meldung: 'Hint' },
      ];
      const latest = [{ status: 'evatr-0002', kategorie: 'Hinweis', meldung: 'Hint' }];

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const diff = (EvatrApiUpdater as any).compareStatusMessages(current, latest);

      expect(diff.modified).toHaveLength(1);
      expect(diff.modified[0].old.httpcode).toBe(400);
      expect(diff.modified[0].new.httpcode).toBeUndefined();
    });

    it('should ignore known upstream quirks for evatr-0001 and evatr-2008', () => {
      const committed = EvatrApiUpdater.committedStatusMessagesAsApi();
      const latest = committed.map((msg) => {
        if (msg.status === 'evatr-0001') {
          return {
            status: msg.status,
            kategorie: msg.kategorie,
            feld: msg.feld,
            meldung: msg.meldung,
          };
        }
        if (msg.status === 'evatr-2008') {
          return {
            ...msg,
            meldung: msg.meldung.replace('liegt eine Besonderheit', 'liegt einer Besonderheit'),
          };
        }
        return msg;
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const diff = (EvatrApiUpdater as any).compareStatusMessages(committed, latest);

      expect(diff.added).toHaveLength(0);
      expect(diff.removed).toHaveLength(0);
      expect(diff.modified).toHaveLength(0);
      expect(diff.ignored).toHaveLength(2);
      expect(diff.ignored.map((i: { status: string }) => i.status)).toEqual([
        'evatr-0001',
        'evatr-2008',
      ]);
    });

    it('should still detect non-ignored changes on evatr-0001 and evatr-2008', () => {
      const committed = EvatrApiUpdater.committedStatusMessagesAsApi();
      const latest = committed.map((msg) => {
        if (msg.status === 'evatr-0001') {
          return { ...msg, httpcode: 400 };
        }
        if (msg.status === 'evatr-2008') {
          return { ...msg, meldung: 'Completely different wording.' };
        }
        return msg;
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const diff = (EvatrApiUpdater as any).compareStatusMessages(committed, latest);

      expect(diff.modified.map((m: { status: string }) => m.status)).toEqual([
        'evatr-0001',
        'evatr-2008',
      ]);
    });
  });

  describe('error handling', () => {
    it('should handle API request errors', async () => {
      mockedAxios.get.mockRejectedValue(new Error('Network error'));

      await expect(EvatrApiUpdater.checkApiDocsUpdate()).rejects.toThrow('Network error');
    });

    it('should handle file system errors', async () => {
      const mockResponse = {
        data: { info: { version: '1.0.0' } },
      };
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValue(mockResponse);

      mockedExistsSync.mockReturnValue(true);
      mockedReadFileSync.mockImplementation(() => {
        throw new Error('File read error');
      });

      const result = await EvatrApiUpdater.checkApiDocsUpdate();
      expect(result.hasUpdate).toBe(true);
      expect(result.currentVersion).toBeUndefined();
    });
  });

  describe('printStatusMessageDiff', () => {
    it('should print differences when messages are added', () => {
      const diff = {
        added: [
          {
            status: 'evatr-0001',
            kategorie: 'Hinweis' as const,
            httpcode: 200,
            meldung: 'New message',
          },
        ],
        removed: [],
        modified: [],
      };

      expect(() => EvatrApiUpdater.printStatusMessageDiff(diff)).not.toThrow();
    });

    it('should print differences when messages are removed', () => {
      const diff = {
        added: [],
        removed: [
          {
            status: 'evatr-0001',
            kategorie: 'Hinweis' as const,
            httpcode: 200,
            meldung: 'Removed message',
          },
        ],
        modified: [],
      };

      expect(() => EvatrApiUpdater.printStatusMessageDiff(diff)).not.toThrow();
    });

    it('should print field-level differences when messages are modified', () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const diff = {
        added: [],
        removed: [],
        modified: [
          {
            status: 'evatr-0002',
            old: {
              status: 'evatr-0002',
              kategorie: 'Hinweis' as const,
              httpcode: 400,
              meldung: 'Old message',
            },
            // Remote payloads sometimes omit httpcode
            new: {
              status: 'evatr-0002',
              kategorie: 'Hinweis' as const,
              meldung: 'New message',
            } as { status: string; kategorie: 'Hinweis'; meldung: string; httpcode?: number },
          },
        ],
      };

      EvatrApiUpdater.printStatusMessageDiff(
        diff as Parameters<typeof EvatrApiUpdater.printStatusMessageDiff>[0]
      );

      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('httpcode:'));
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('meldung:'));
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('<missing>'));
      consoleSpy.mockRestore();
    });

    it('should print no differences message when no changes', () => {
      const diff = {
        added: [],
        removed: [],
        modified: [],
      };

      expect(() => EvatrApiUpdater.printStatusMessageDiff(diff)).not.toThrow();
    });

    it('should print ignored known differences from printStatusMessageDiff', () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const diff = {
        added: [],
        removed: [],
        modified: [],
        ignored: [
          {
            status: 'evatr-0001',
            field: 'httpcode' as const,
            expectedLocal: 200,
            ignoredRemote: undefined,
            reason: 'Upstream API omits httpcode for evatr-0001; local constants keep 200.',
          },
        ],
      };

      EvatrApiUpdater.printStatusMessageDiff(diff);

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Ignored known upstream status message differences (1)')
      );
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('evatr-0001 (httpcode)'));
      consoleSpy.mockRestore();
    });
  });

  describe('compareApiDocs / printApiDocsDiff', () => {
    it('should summarize version and path changes', () => {
      const diff = EvatrApiUpdater.compareApiDocs(
        { info: { version: '1.0.0' }, paths: { '/old': {}, '/shared': {} } },
        { info: { version: '2.0.0' }, paths: { '/new': {}, '/shared': {} } },
        '1.0.0',
        '2.0.0'
      );

      expect(diff.versionChanged).toBe(true);
      expect(diff.pathsAdded).toEqual(['/new']);
      expect(diff.pathsRemoved).toEqual(['/old']);
      expect(diff.summaryLines.some((l) => l.includes('1.0.0 → 2.0.0'))).toBe(true);
    });

    it('should explain missing local baseline without treating paths as added', () => {
      const diff = EvatrApiUpdater.compareApiDocs(
        undefined,
        { info: { version: '2.0.0' }, paths: { '/v1/abfrage': {} } },
        undefined,
        '2.0.0'
      );
      expect(diff.summaryLines[0]).toContain('No local docs/api-docs.json baseline');
      expect(diff.pathsAdded).toEqual([]);
      expect(diff.summaryLines.some((l) => l.includes('Remote paths'))).toBe(true);
      expect(() => EvatrApiUpdater.printApiDocsDiff(diff)).not.toThrow();
    });
  });

  describe('updateConstantsFile', () => {
    it('should update constants file with new status messages', async () => {
      const statusMessages: StatusMessage[] = [
        { status: 'evatr-0000', category: 'Result', http: 200, message: 'Valid' },
        { status: 'evatr-0001', category: 'Error', http: 400, message: 'Invalid' },
      ];

      const mockConstantsContent = `
export const STATUS_MESSAGES: Record<string, ApiStatusMessage> = {
  'evatr-0000': { status: 'evatr-0000', category: 'Result', http: 200, message: 'Old message' }
};
`;

      mockedReadFileSync.mockReturnValue(mockConstantsContent);

      await EvatrApiUpdater.updateConstantsFile(statusMessages);

      expect(mockedReadFileSync).toHaveBeenCalledWith('./src/constants.ts', 'utf8');
      expect(mockedWriteFileSync).toHaveBeenCalledTimes(1);
    });

    it('should handle file read errors in updateConstantsFile', async () => {
      const statusMessages: StatusMessage[] = [
        { status: 'evatr-0000', category: 'Result', http: 200, message: 'Valid' },
      ];

      mockedReadFileSync.mockImplementation(() => {
        throw new Error('File not found');
      });

      await expect(EvatrApiUpdater.updateConstantsFile(statusMessages)).rejects.toThrow(
        'File not found'
      );
    });

    it('should handle file write errors in updateConstantsFile', async () => {
      const statusMessages: StatusMessage[] = [
        { status: 'evatr-0000', category: 'Result', http: 200, message: 'Valid' },
      ];

      const mockConstantsContent = `
export const STATUS_MESSAGES: Record<string, ApiStatusMessage> = {};
`;

      mockedReadFileSync.mockReturnValue(mockConstantsContent);
      mockedWriteFileSync.mockImplementation(() => {
        throw new Error('Permission denied');
      });

      await expect(EvatrApiUpdater.updateConstantsFile(statusMessages)).rejects.toThrow(
        'Permission denied'
      );
    });
  });

  describe('checkAndUpdateAll', () => {
    it('should run complete update check with no updates available', async () => {
      // Mock API docs check - no update
      const apiDocsResponse = { data: { info: { version: '1.0.0' }, paths: {} } };
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(apiDocsResponse);
      mockedExistsSync.mockReturnValue(true);
      mockedReadFileSync.mockReturnValue(JSON.stringify({ info: { version: '1.0.0' }, paths: {} }));

      // Mock status messages check - matches committed constants
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce({
        data: EvatrApiUpdater.committedStatusMessagesAsApi(),
      });

      const result = await EvatrApiUpdater.checkAndUpdateAll({ persist: false });
      expect(result.hasChanges).toBe(false);
    });

    it('should run complete update check with updates available', async () => {
      // Mock API docs check - update available
      const apiDocsResponse = { data: { info: { version: '2.0.0' }, paths: { '/new': {} } } };
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(apiDocsResponse);
      mockedExistsSync.mockReturnValue(true);
      mockedReadFileSync.mockReturnValue(JSON.stringify({ info: { version: '1.0.0' }, paths: {} }));

      // Mock API docs download
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(apiDocsResponse);

      // Mock status messages check - added message versus constants
      const statusMessagesResponse = {
        data: [
          ...EvatrApiUpdater.committedStatusMessagesAsApi(),
          {
            status: 'evatr-9999',
            kategorie: 'Hinweis',
            httpcode: 200,
            meldung: 'New message',
          },
        ],
      };
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(
        statusMessagesResponse
      );

      // Mock status messages download
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(
        statusMessagesResponse
      );

      const result = await EvatrApiUpdater.checkAndUpdateAll();
      expect(result.hasChanges).toBe(true);
      expect(mockedWriteFileSync).toHaveBeenCalled();
    });

    it('should handle no update path in checkAndUpdateAll', async () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();

      // Mock API docs check - no update
      const apiDocsResponse = { data: { info: { version: '1.0.0' }, paths: {} } };
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(apiDocsResponse);
      mockedExistsSync.mockReturnValueOnce(true);
      mockedReadFileSync.mockReturnValueOnce(
        JSON.stringify({ info: { version: '1.0.0' }, paths: {} })
      );

      // Mock status messages check - matches committed constants
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce({
        data: EvatrApiUpdater.committedStatusMessagesAsApi(),
      });

      const result = await EvatrApiUpdater.checkAndUpdateAll({ persist: false });
      expect(result.hasChanges).toBe(false);

      // Verify that the "API docs are up to date" message was logged
      expect(consoleSpy).toHaveBeenCalledWith('📄 API docs are up to date');

      consoleSpy.mockRestore();
    });

    it('should not treat missing local api-docs as a change in CI mode', async () => {
      const apiDocsResponse = { data: { info: { version: '2.0.0' }, paths: {} } };
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(apiDocsResponse);
      mockedExistsSync.mockReturnValue(false);

      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce({
        data: EvatrApiUpdater.committedStatusMessagesAsApi(),
      });

      const result = await EvatrApiUpdater.checkAndUpdateAll({ ci: true });
      expect(result.hasChanges).toBe(false);
      expect(result.apiDocs.hasUpdate).toBe(true); // missing local file
      expect(mockedWriteFileSync).not.toHaveBeenCalled();
    });

    it('should count OpenAPI path changes as updates in CI when a local baseline exists', async () => {
      const apiDocsResponse = {
        data: { info: { version: '1.0.0' }, paths: { '/old': {}, '/new': {} } },
      };
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(apiDocsResponse);
      mockedExistsSync.mockReturnValue(true);
      mockedReadFileSync.mockReturnValue(
        JSON.stringify({ info: { version: '1.0.0' }, paths: { '/old': {} } })
      );

      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce({
        data: EvatrApiUpdater.committedStatusMessagesAsApi(),
      });

      const result = await EvatrApiUpdater.checkAndUpdateAll({ ci: true });
      expect(result.hasChanges).toBe(true);
      expect(result.apiDocs.hasUpdate).toBe(true);
      expect(result.apiDocs.diff?.pathsAdded).toEqual(['/new']);
      expect(mockedWriteFileSync).not.toHaveBeenCalled();
    });

    it('should report status message changes in CI mode without persisting files', async () => {
      const apiDocsResponse = { data: { info: { version: '1.0.0' }, paths: {} } };
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(apiDocsResponse);
      mockedExistsSync.mockReturnValue(false);

      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce({
        data: [
          ...EvatrApiUpdater.committedStatusMessagesAsApi(),
          {
            status: 'evatr-9999',
            kategorie: 'Hinweis',
            httpcode: 200,
            meldung: 'Extra',
          },
        ],
      });

      const result = await EvatrApiUpdater.checkAndUpdateAll({ ci: true });
      expect(result.hasChanges).toBe(true);
      expect(result.statusMessages.hasUpdate).toBe(true);
      expect(mockedWriteFileSync).not.toHaveBeenCalled();
    });

    it('should log ignored upstream status message differences during checkAndUpdateAll', async () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();

      const apiDocsResponse = { data: { info: { version: '1.0.0' }, paths: {} } };
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce(apiDocsResponse);
      mockedExistsSync.mockReturnValue(false);

      const remoteWithQuirks = EvatrApiUpdater.committedStatusMessagesAsApi().map((msg) => {
        if (msg.status === 'evatr-0001') {
          return {
            status: msg.status,
            kategorie: msg.kategorie,
            feld: msg.feld,
            meldung: msg.meldung,
          };
        }
        return msg;
      });
      (axios.get as jest.MockedFunction<typeof axios.get>).mockResolvedValueOnce({
        data: remoteWithQuirks,
      });

      const result = await EvatrApiUpdater.checkAndUpdateAll({ ci: true });
      expect(result.hasChanges).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Ignored known upstream status message differences (1)')
      );
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('evatr-0001 (httpcode)'));

      consoleSpy.mockRestore();
    });

    it('should handle errors in checkAndUpdateAll', async () => {
      // Mock the first API call (checkApiDocsUpdate) to fail with network error
      (axios.get as jest.MockedFunction<typeof axios.get>).mockRejectedValueOnce(
        new Error('Network error')
      );

      await expect(EvatrApiUpdater.checkAndUpdateAll()).rejects.toThrow('Network error');
    });
  });

  describe('updateConstantsFromFile', () => {
    it('should update constants from a file', async () => {
      const statusMessages = [
        { status: 'evatr-0000', category: 'Result', http: 200, message: 'Valid' },
      ];

      mockedReadFileSync.mockReturnValueOnce(JSON.stringify(statusMessages));
      mockedReadFileSync.mockReturnValueOnce(
        'export const STATUS_MESSAGES: Record<string, ApiStatusMessage> = {};'
      );

      await expect(
        EvatrApiUpdater.updateConstantsFromFile('/path/to/file.json')
      ).resolves.not.toThrow();
      expect(mockedWriteFileSync).toHaveBeenCalled();
    });

    it('should handle file read errors in updateConstantsFromFile', async () => {
      mockedReadFileSync.mockImplementation(() => {
        throw new Error('File not found');
      });

      await expect(EvatrApiUpdater.updateConstantsFromFile('/path/to/file.json')).rejects.toThrow(
        'File not found'
      );
    });

    it('should handle JSON parse errors in updateConstantsFromFile', async () => {
      mockedReadFileSync.mockReturnValue('invalid json');

      await expect(EvatrApiUpdater.updateConstantsFromFile('/path/to/file.json')).rejects.toThrow();
    });

    it('should map all category types correctly (Ergebnis, Fehler, Hint)', async () => {
      const statusMessages = [
        { status: 'evatr-0000', kategorie: 'Ergebnis', httpcode: 200, meldung: 'Valid' },
        { status: 'evatr-0004', kategorie: 'Fehler', httpcode: 400, meldung: 'Error' },
        { status: 'evatr-0001', kategorie: 'Hinweis', httpcode: 200, meldung: 'Hint' },
      ];

      mockedReadFileSync.mockReturnValueOnce(JSON.stringify(statusMessages));
      mockedReadFileSync.mockReturnValueOnce(
        'export const STATUS_MESSAGES: Record<string, ApiStatusMessage> = {};'
      );

      await expect(
        EvatrApiUpdater.updateConstantsFromFile('/path/to/file.json')
      ).resolves.not.toThrow();
      expect(mockedWriteFileSync).toHaveBeenCalled();
    });
  });
});
