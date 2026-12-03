/* Copyright (c) 2026, VRAI Labs and/or its affiliates. All rights reserved.
 *
 * This software is licensed under the Apache License, Version 2.0 (the
 * "License") as published by the Apache Software Foundation.
 *
 * You may not use this file except in compliance with the License. You may
 * obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
 * WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
 * License for the specific language governing permissions and limitations
 * under the License.
 */
const assert = require("assert");
const jose = require("jose");
const { parseJWTWithoutSignatureVerification } = require("../../lib/build/recipe/session/jwt");
const { getInfoFromAccessToken, validateAccessTokenStructure } = require("../../lib/build/recipe/session/accessToken");
const STError = require("../../lib/build/recipe/session/error").default;

function toBase64Url(objOrString) {
    const raw = typeof objOrString === "string" ? objOrString : JSON.stringify(objOrString);
    return Buffer.from(raw, "utf8").toString("base64url");
}

function makeRawJwt(header, payload, signature = "sig") {
    return `${toBase64Url(header)}.${toBase64Url(payload)}.${signature}`;
}

function makeV5Payload(overrides = {}) {
    const nowSec = Math.floor(Date.now() / 1000);
    return {
        sub: "user-123",
        rsub: "user-123",
        tId: "public",
        sessionHandle: "session-handle-1",
        refreshTokenHash1: "refresh-hash-1",
        antiCsrfToken: "anti-csrf-1",
        iat: nowSec - 10,
        exp: nowSec + 3600,
        ...overrides,
    };
}

describe("Access token & JWT edge cases", () => {
    describe("parseJWTWithoutSignatureVerification", () => {
        it("should reject JWTs that do not have three dot-separated segments", () => {
            for (const malformed of ["", "abc", "a.b", "a.b.c.d"]) {
                assert.throws(() => parseJWTWithoutSignatureVerification(malformed), /Invalid JWT/);
            }
        });

        it("should reject malformed base64/JSON headers and payloads", () => {
            const badHeaderJwt = `not-valid-json.${toBase64Url(makeV5Payload())}.sig`;
            assert.throws(() => parseJWTWithoutSignatureVerification(badHeaderJwt));

            const validHeader = toBase64Url({ alg: "RS256", typ: "JWT", version: "5", kid: "d-key-1" });
            const badPayloadJwt = `${validHeader}.not-valid-json.sig`;
            assert.throws(() => parseJWTWithoutSignatureVerification(badPayloadJwt));
        });

        it("should reject non-object JSON headers without throwing TypeError", () => {
            for (const nonObjectHeader of ["null", "123", "true", '"JWT"', "[]"]) {
                const token = makeRawJwt(nonObjectHeader, makeV5Payload());
                assert.throws(() => parseJWTWithoutSignatureVerification(token), {
                    name: "Error",
                    message: "JWT header mismatch",
                });
            }
        });

        it("should reject headers with alg set to none (case-insensitive)", () => {
            for (const alg of ["none", "None", "NONE"]) {
                const token = makeRawJwt({ alg, typ: "JWT", version: "5", kid: "d-key-1" }, makeV5Payload());
                assert.throws(() => parseJWTWithoutSignatureVerification(token), {
                    name: "Error",
                    message: "JWT header mismatch",
                });
            }
        });

        it("should reject invalid typ, version, and kid headers", () => {
            const invalidHeaders = [
                { alg: "RS256", typ: "JWS", version: "5", kid: "d-key-1" },
                { alg: "RS256", version: "5", kid: "d-key-1" },
                { alg: "RS256", typ: "JWT", version: 5, kid: "d-key-1" },
                { alg: "RS256", typ: "JWT", version: "5abc", kid: "d-key-1" },
                { alg: "RS256", typ: "JWT", version: "3.5", kid: "d-key-1" },
                { alg: "RS256", typ: "JWT", version: "", kid: "d-key-1" },
                { alg: "RS256", typ: "JWT", version: "2", kid: "d-key-1" },
                { alg: "RS256", typ: "JWT", version: "5" },
                { alg: "RS256", typ: "JWT", version: "5", kid: null },
                { alg: "RS256", typ: "JWT", version: "5", kid: "" },
                { alg: "RS256", typ: "JWT", version: "5", kid: 123 },
            ];

            for (const header of invalidHeaders) {
                const token = makeRawJwt(header, makeV5Payload());
                assert.throws(() => parseJWTWithoutSignatureVerification(token), {
                    name: "Error",
                    message: "JWT header mismatch",
                });
            }
        });

        it("should default to version 3 when version header is omitted on valid v3+ header", () => {
            const token = makeRawJwt({ alg: "RS256", typ: "JWT", kid: "s-key-1" }, makeV5Payload());
            const parsed = parseJWTWithoutSignatureVerification(token);
            assert.strictEqual(parsed.version, 3);
            assert.strictEqual(parsed.kid, "s-key-1");
        });

        it("should parse legacy v2 header without kid", () => {
            const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", version: "2" })).toString("base64");
            const payload = Buffer.from(
                JSON.stringify({
                    sessionHandle: "h1",
                    userId: "u1",
                    refreshTokenHash1: "r1",
                    userData: {},
                    expiryTime: Date.now() + 60000,
                    timeCreated: Date.now(),
                })
            ).toString("base64");
            const parsed = parseJWTWithoutSignatureVerification(`${header}.${payload}.sig`);
            assert.strictEqual(parsed.version, 2);
            assert.strictEqual(parsed.kid, undefined);
        });
    });

    describe("validateAccessTokenStructure", () => {
        it("should reject non-object payloads without throwing TypeError", () => {
            for (const badPayload of [null, undefined, 123, "str", true, []]) {
                assert.throws(() => validateAccessTokenStructure(badPayload, 5), {
                    name: "Error",
                    message: "Access token does not contain all the information. Maybe the structure has changed?",
                });
            }
        });

        it("should reject non-finite exp/iat/expiryTime/timeCreated values", () => {
            for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
                assert.throws(
                    () => validateAccessTokenStructure(makeV5Payload({ exp: badNum }), 5),
                    /Access token does not contain all the information/
                );
                assert.throws(
                    () => validateAccessTokenStructure(makeV5Payload({ iat: badNum }), 5),
                    /Access token does not contain all the information/
                );
                assert.throws(
                    () =>
                        validateAccessTokenStructure(
                            {
                                sessionHandle: "h1",
                                userId: "u1",
                                refreshTokenHash1: "r1",
                                userData: {},
                                expiryTime: badNum,
                                timeCreated: Date.now(),
                            },
                            2
                        ),
                    /Access token does not contain all the information/
                );
            }
        });

        it("should reject tokens with non-zero stt claim", () => {
            assert.throws(() => validateAccessTokenStructure(makeV5Payload({ stt: 1 }), 5), /Wrong token type/);
        });
    });

    describe("getInfoFromAccessToken", () => {
        let publicJwk;
        let privateKey;
        let jwks;

        before(async () => {
            const keyPair = await jose.generateKeyPair("RS256");
            privateKey = keyPair.privateKey;
            publicJwk = await jose.exportJWK(keyPair.publicKey);
            publicJwk.kid = "d-test-kid";
            publicJwk.use = "sig";
            publicJwk.alg = "RS256";
            jwks = jose.createLocalJWKSet({ keys: [publicJwk] });
        });

        it("should verify a valid signed v5 access token", async () => {
            const payload = makeV5Payload();
            const rawToken = await new jose.SignJWT(payload)
                .setProtectedHeader({ alg: "RS256", typ: "JWT", version: "5", kid: "d-test-kid" })
                .sign(privateKey);

            const parsed = parseJWTWithoutSignatureVerification(rawToken);
            const info = await getInfoFromAccessToken(parsed, jwks, true);

            assert.strictEqual(info.sessionHandle, payload.sessionHandle);
            assert.strictEqual(info.userId, payload.sub);
            assert.strictEqual(info.recipeUserId.getAsString(), payload.rsub);
            assert.strictEqual(info.tenantId, payload.tId);
            assert.strictEqual(info.antiCsrfToken, payload.antiCsrfToken);
        });

        it("should reject expired access tokens with TRY_REFRESH_TOKEN", async () => {
            const nowSec = Math.floor(Date.now() / 1000);
            const payload = makeV5Payload({ iat: nowSec - 120, exp: nowSec - 60 });
            const rawToken = await new jose.SignJWT(payload)
                .setProtectedHeader({ alg: "RS256", typ: "JWT", version: "5", kid: "d-test-kid" })
                .sign(privateKey);

            const parsed = parseJWTWithoutSignatureVerification(rawToken);
            await assert.rejects(
                () => getInfoFromAccessToken(parsed, jwks, false),
                (err) => err instanceof STError && err.type === STError.TRY_REFRESH_TOKEN
            );
        });

        it("should reject alg=none tokens even if passed directly to getInfoFromAccessToken", async () => {
            const rawToken = makeRawJwt(
                { alg: "none", typ: "JWT", version: "5", kid: "d-test-kid" },
                makeV5Payload(),
                ""
            );
            const jwtInfo = {
                version: 5,
                kid: "d-test-kid",
                rawTokenString: rawToken,
                rawPayload: rawToken.split(".")[1],
                header: rawToken.split(".")[0],
                payload: makeV5Payload(),
                signature: "",
            };

            await assert.rejects(
                () => getInfoFromAccessToken(jwtInfo, jwks, false),
                (err) => err instanceof STError && err.type === STError.TRY_REFRESH_TOKEN
            );
        });

        it("should reject tokens missing antiCsrfToken when doAntiCsrfCheck is true", async () => {
            const payload = makeV5Payload();
            delete payload.antiCsrfToken;
            const rawToken = await new jose.SignJWT(payload)
                .setProtectedHeader({ alg: "RS256", typ: "JWT", version: "5", kid: "d-test-kid" })
                .sign(privateKey);

            const parsed = parseJWTWithoutSignatureVerification(rawToken);
            await assert.rejects(
                () => getInfoFromAccessToken(parsed, jwks, true),
                (err) => err instanceof STError && err.type === STError.TRY_REFRESH_TOKEN
            );
        });
    });
});
