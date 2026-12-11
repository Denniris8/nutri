const assert = require('node:assert/strict');
const test = require('node:test');
const {
  decryptGarminCredentials,
  encryptGarminCredentials,
  issueGarminProof,
  verifyGarminProof,
} = require('./integration-credentials.js');

const secret = 'test-secret-for-garmin-credentials';

test('Garmin proof is bound to the account and exact credentials', () => {
  const proof = issueGarminProof({
    email: 'user@example.com', password: 'pass', userId: 24, secret,
  });

  assert.equal(verifyGarminProof({ proof, email: 'user@example.com', password: 'pass', userId: 24, secret }), true);
  assert.equal(verifyGarminProof({ proof, email: 'user@example.com', password: 'other', userId: 24, secret }), false);
  assert.equal(verifyGarminProof({ proof, email: 'user@example.com', password: 'pass', userId: 25, secret }), false);
});

test('Garmin credential encryption rejects ciphertext tampering', () => {
  const encrypted = encryptGarminCredentials('user@example.com', 'pass', secret);

  assert.deepEqual(decryptGarminCredentials(encrypted, secret), { email: 'user@example.com', password: 'pass' });
  assert.throws(() => decryptGarminCredentials({ ...encrypted, ciphertext: `${encrypted.ciphertext}00` }, secret));
});
