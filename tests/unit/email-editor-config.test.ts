import { describe, expect, it } from 'vitest';
import { readMailTestConfiguration } from '../../scripts/email-editor/config.ts';
import { testMailEnvironment } from '../fixtures/email-editor-mail.ts';

describe('mail test configuration', () => {
  it('uses direct DKIM by default without requiring trusted provider headers', () => {
    const environment: NodeJS.ProcessEnv = {
      ...testMailEnvironment,
      WEB_EDIT_AUTH_HEADERS_VERIFIED: 'false',
      WEB_EDIT_TRUSTED_AUTHSERV_ID: '',
    };
    delete environment.WEB_EDIT_AUTH_MODE;
    expect(readMailTestConfiguration(environment).authMode).toBe('dkim');
    expect(() => readMailTestConfiguration({ ...environment, WEB_EDIT_AUTH_MODE: 'none' })).toThrow(
      'WEB_EDIT_AUTH_MODE',
    );
  });
  it('allows initialization without an authserv-id only while provider trust remains disabled', () => {
    const pending = {
      ...testMailEnvironment,
      WEB_EDIT_TRUSTED_AUTHSERV_ID: '',
      WEB_EDIT_AUTH_HEADERS_VERIFIED: 'false',
    };
    expect(readMailTestConfiguration(pending)).toMatchObject({
      trustedAuthservId: '',
      authHeadersVerified: false,
    });
    expect(() =>
      readMailTestConfiguration({ ...pending, WEB_EDIT_AUTH_HEADERS_VERIFIED: 'true' }),
    ).toThrow('Falta WEB_EDIT_TRUSTED_AUTHSERV_ID');
    expect(() =>
      readMailTestConfiguration({
        ...pending,
        WEB_EDIT_TRUSTED_AUTHSERV_ID: 'https://not-an-authserv-id',
      }),
    ).toThrow('Revisa WEB_EDIT_TRUSTED_AUTHSERV_ID');
  });
  it('uses explicit test scope, independent credentials and safe defaults', () => {
    const config = readMailTestConfiguration(testMailEnvironment);
    expect(config).toMatchObject({
      sendEnabled: false,
      authHeadersVerified: true,
      imap: { port: 993, mailbox: 'INBOX' },
      smtp: { port: 587, secure: false },
    });
    expect(config.account).toMatch(/^[a-f0-9]{64}$/);
    expect(config.account).not.toContain('worker');
    expect(
      readMailTestConfiguration({ ...testMailEnvironment, WEB_EDIT_SMTP_SECURE: 'true' }).smtp
        .secure,
    ).toBe(true);
  });

  it.each([
    ['WEB_EDIT_MODE', 'production'],
    ['WEB_EDIT_MODE', 'disabled'],
    ['WEB_EDIT_TEST_SENDER', 'outsider@example.test'],
    ['WEB_EDIT_ALLOWED_SENDERS', 'bad'],
    ['WEB_EDIT_ALLOWED_SENDERS', 'worker@example.test'],
    ['WEB_EDIT_STATE_DIR', 'relative/state'],
    ['WEB_EDIT_IMAP_HOST', 'https://imap.example.test'],
    ['WEB_EDIT_SMTP_HOST', 'server\nsecret'],
    ['WEB_EDIT_IMAP_PORT', '0'],
    ['WEB_EDIT_SMTP_PORT', '65536'],
    ['WEB_EDIT_IMAP_PORT', '2.5'],
    ['WEB_EDIT_AUTH_HEADERS_VERIFIED', 'yes'],
    ['WEB_EDIT_SEND_ENABLED', '1'],
    ['WEB_EDIT_IMAP_MAILBOX', '\n'],
    ['WEB_EDIT_IMAP_MAILBOX', ''],
  ])('rejects invalid %s without echoing its value', (key, value) => {
    expect(() => readMailTestConfiguration({ ...testMailEnvironment, [key]: value })).toThrow(
      /Revisa/,
    );
  });

  it('reports the missing variable name without printing a supplied password', () => {
    const environment = {
      ...testMailEnvironment,
      WEB_EDIT_SMTP_PASSWORD: '',
      WEB_EDIT_IMAP_PASSWORD: '',
    };
    expect(() => readMailTestConfiguration(environment)).toThrow('Falta WEB_EDIT_IMAP_PASSWORD');
    expect(() =>
      readMailTestConfiguration({ ...environment, WEB_EDIT_ALLOWED_SENDERS: '' }),
    ).toThrow('Falta WEB_EDIT_ALLOWED_SENDERS');
    const defaults = { ...testMailEnvironment };
    delete defaults.WEB_EDIT_SEND_ENABLED;
    delete defaults.WEB_EDIT_AUTH_HEADERS_VERIFIED;
    expect(readMailTestConfiguration(defaults)).toMatchObject({
      sendEnabled: false,
      authHeadersVerified: false,
    });
  });

  it('derives duplicate mailbox and review fields from the explicit minimum configuration', () => {
    const minimal = {
      ...testMailEnvironment,
      WEB_EDIT_FROM: '',
      WEB_EDIT_SMTP_USER: '',
      WEB_EDIT_SMTP_PASSWORD: '',
      WEB_EDIT_ADMIN_TO: '',
      WEB_EDIT_TEST_SENDER: '',
    };
    const config = readMailTestConfiguration(minimal);
    expect(config.policy.ownAddress).toBe(testMailEnvironment.WEB_EDIT_IMAP_USER);
    expect(config.smtp.user).toBe(config.imap.user);
    expect(config.smtp.password).toBe(config.imap.password);
    expect(config.policy.adminAddress).toBe('editor@example.test');
    expect(config.testSender).toBe('editor@example.test');
  });

  it('requires an independent mailbox even when bandos credentials are available', () => {
    const independent = {
      ...testMailEnvironment,
      WEB_EDIT_REUSE_BANDOS_MAILBOX: 'false',
      WEB_EDIT_IMAP_HOST: 'imap.dondominio.com',
      WEB_EDIT_SMTP_HOST: 'smtp.dondominio.com',
      WEB_EDIT_IMAP_USER: '',
      WEB_EDIT_IMAP_PASSWORD: '',
      WEB_EDIT_SMTP_USER: '',
      WEB_EDIT_SMTP_PASSWORD: '',
      BANDOS_SMTP_HOST: 'smtp.dondominio.com',
      BANDOS_SMTP_USER: 'worker@example.test',
      BANDOS_SMTP_PASSWORD: 'fixture-existing-password',
    };
    expect(() => readMailTestConfiguration(independent)).toThrow('Falta WEB_EDIT_IMAP_USER');
    expect(() =>
      readMailTestConfiguration({ ...independent, WEB_EDIT_REUSE_BANDOS_MAILBOX: 'true' }),
    ).toThrow('buzón independiente');
    expect(() =>
      readMailTestConfiguration({ ...independent, WEB_EDIT_IMAP_USER: 'requests@example.test' }),
    ).toThrow('Falta WEB_EDIT_IMAP_PASSWORD');
    const config = readMailTestConfiguration({
      ...independent,
      WEB_EDIT_IMAP_USER: 'requests@example.test',
      WEB_EDIT_IMAP_PASSWORD: 'fixture-independent-password',
    });
    expect(config.imap.user).toBe('requests@example.test');
    expect(config.imap.password).toBe('fixture-independent-password');
    expect(config.smtp.password).toBe(config.imap.password);
  });
});
