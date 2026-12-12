import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const voiceCalling = readFileSync(new URL('./crm/VoiceCalling.tsx', import.meta.url), 'utf8');
const campaigns = readFileSync(new URL('./crm/VoiceCampaignsTab.tsx', import.meta.url), 'utf8');
const history = readFileSync(new URL('./crm/VoiceHistoryTab.tsx', import.meta.url), 'utf8');
const reports = readFileSync(new URL('./crm/VoiceReportsTab.tsx', import.meta.url), 'utf8');

test('outbound UI requires valid length and prevents duplicate pending submissions', () => {
  assert.match(voiceCalling, /if \(outboundPending\) return/);
  assert.match(voiceCalling, /digits\.length < 10|digits\.length > 15/);
  assert.match(voiceCalling, /disabled=\{outboundPending\}/);
  assert.match(voiceCalling, /data\?\.ok === true/);
  assert.match(voiceCalling, /Outbound AI call initiated/);
});

test('campaign wizard validates trimmed campaign name inline', () => {
  assert.match(campaigns, /if \(!name\.trim\(\)\)/);
  assert.match(campaigns, /Campaign name is required/);
  assert.match(campaigns, /role="alert"/);
  assert.match(campaigns, /setNameError/);
});

test('history export uses an authenticated CSV blob and revokes object URL', () => {
  assert.match(history, /credentials: 'include'/);
  assert.match(history, /text\/csv/);
  assert.match(history, /URL\.createObjectURL\(blob\)/);
  assert.match(history, /URL\.revokeObjectURL\(objectUrl\)/);
});

test('reports export uses an authenticated CSV blob and revokes object URL', () => {
  assert.match(reports, /credentials: 'include'/);
  assert.match(reports, /text\/csv/);
  assert.match(reports, /URL\.createObjectURL\(blob\)/);
  assert.match(reports, /URL\.revokeObjectURL\(objectUrl\)/);
});
