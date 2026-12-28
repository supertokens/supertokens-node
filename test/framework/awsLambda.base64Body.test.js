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
const { printPath, resetAll } = require("../utils");
const assert = require("assert");
const SuperTokens = require("../../lib/build").default;
const ThirdParty = require("../../lib/build/recipe/thirdparty");
const { middleware } = require("../../framework/awsLambda");
const { AWSRequest } = require("../../lib/build/framework/awsLambda/framework");

const callbackPath = "/auth/callback/apple";
const formHeaders = { "content-type": "application/x-www-form-urlencoded" };

function v2Event(body, isBase64Encoded) {
    return {
        version: "2.0",
        rawPath: callbackPath,
        rawQueryString: "",
        headers: formHeaders,
        requestContext: {
            apiId: "abc123",
            domainName: "api.example.com",
            stage: "$default",
            http: { method: "POST", path: callbackPath },
        },
        body,
        isBase64Encoded,
    };
}

function v1Event(body, isBase64Encoded) {
    return {
        path: callbackPath,
        httpMethod: "POST",
        headers: formHeaders,
        requestContext: { apiId: "abc123", domainName: "api.example.com", path: callbackPath, stage: "prod" },
        queryStringParameters: null,
        body,
        isBase64Encoded,
    };
}

const toBase64 = (text) => Buffer.from(text, "utf-8").toString("base64");

describe(`AWS Lambda base64 encoded bodies: ${printPath(
    "[test/framework/awsLambda.base64Body.test.js]"
)}`, function () {
    beforeEach(resetAll);
    after(resetAll);

    for (const [version, makeEvent] of [
        ["v1", v1Event],
        ["v2", v2Event],
    ]) {
        it(`parses JSON and form bodies of payload ${version} events`, async function () {
            const json = JSON.stringify({ name: "Zoë 🙂" });
            const form = new URLSearchParams({ name: "Zoë 🙂", code: "a+b/c=" }).toString();

            for (const event of [makeEvent(json, false), makeEvent(toBase64(json), true)]) {
                assert.deepStrictEqual(await new AWSRequest(event).getJSONBody(), { name: "Zoë 🙂" });
            }
            for (const event of [makeEvent(form, false), makeEvent(toBase64(form), true)]) {
                assert.deepStrictEqual(await new AWSRequest(event).getFormData(), { name: "Zoë 🙂", code: "a+b/c=" });
            }
        });

        it(`treats a missing body of payload ${version} events as empty`, async function () {
            for (const body of [null, undefined]) {
                assert.deepStrictEqual(await new AWSRequest(makeEvent(body, true)).getJSONBody(), {});
                assert.deepStrictEqual(await new AWSRequest(makeEvent(body, true)).getFormData(), {});
            }
        });

        it(`does not decode payload ${version} events that are not marked as base64`, async function () {
            // "1234" is valid base64 and valid JSON.
            assert.strictEqual(await new AWSRequest(makeEvent("1234", false)).getJSONBody(), 1234);
            assert.strictEqual(await new AWSRequest(makeEvent("1234", undefined)).getJSONBody(), 1234);
        });

        it(`redirects the Sign in with Apple callback of payload ${version} events`, async function () {
            SuperTokens.init({
                framework: "awsLambda",
                supertokens: { connectionURI: "http://localhost:1" },
                appInfo: {
                    appName: "test",
                    apiDomain: "https://api.example.com",
                    websiteDomain: "https://example.com",
                },
                recipeList: [ThirdParty.init()],
                telemetry: false,
            });
            const frontendRedirectURI = "https://example.com/auth/callback/apple";
            const form = new URLSearchParams({
                code: "abc",
                state: toBase64(JSON.stringify({ frontendRedirectURI })),
            }).toString();

            const plain = await middleware()(makeEvent(form, false), undefined);
            const encoded = await middleware()(makeEvent(toBase64(form), true), undefined);

            assert.strictEqual(plain.statusCode, 303);
            assert.deepStrictEqual(encoded, plain);
        });
    }
});
