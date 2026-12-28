/* Copyright (c) 2021, VRAI Labs and/or its affiliates. All rights reserved.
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
import type {
    APIGatewayProxyEventV2,
    APIGatewayProxyEvent,
    APIGatewayProxyResult,
    APIGatewayProxyStructuredResultV2,
    Handler,
    Context,
    Callback,
} from "aws-lambda";
import { HTTPMethod } from "../../types";
import {
    decodeBase64,
    getFromObjectCaseInsensitive,
    makeDefaultUserContextFromAPI,
    normaliseHttpMethod,
} from "../../utils";
import { BaseRequest } from "../request";
import { BaseResponse } from "../response";
import { normalizeHeaderValue, getCookieValueFromHeaders, serializeCookieValue } from "../utils";
import { COOKIE_HEADER } from "../constants";
import { SessionContainerInterface } from "../../recipe/session/types";
import SuperTokens from "../../supertokens";
import { Framework } from "../types";
import STError from "../../error";

export class AWSRequest extends BaseRequest {
    private event: APIGatewayProxyEventV2 | APIGatewayProxyEvent;

    constructor(event: APIGatewayProxyEventV2 | APIGatewayProxyEvent) {
        super();
        this.original = event;
        this.event = event;
    }

    // API Gateway can deliver any body base64 encoded, depending on its content type and the API's configuration.
    private getBodyAsString(body: string): string {
        return this.event.isBase64Encoded ? decodeBase64(body) : body;
    }

    protected getFormDataFromRequestBody = async (): Promise<any> => {
        if (this.event.body === null || this.event.body === undefined) {
            return {};
        } else {
            try {
                const parsedUrlEncodedFormData = Object.fromEntries(
                    new URLSearchParams(this.getBodyAsString(this.event.body)).entries()
                );
                return parsedUrlEncodedFormData === undefined ? {} : parsedUrlEncodedFormData;
            } catch (err) {
                throw new STError({
                    type: STError.BAD_INPUT_ERROR,
                    message: "API input error: Please make sure to pass valid url encoded form in the request body",
                });
            }
        }
    };

    protected getJSONFromRequestBody = async (): Promise<any> => {
        if (this.event.body === null || this.event.body === undefined) {
            return {};
        } else {
            const parsedJSONBody = JSON.parse(this.getBodyAsString(this.event.body));
            return parsedJSONBody === undefined ? {} : parsedJSONBody;
        }
    };

    getKeyValueFromQuery = (key: string): string | undefined => {
        if (this.event.queryStringParameters === undefined || this.event.queryStringParameters === null) {
            return undefined;
        }
        let value = this.event.queryStringParameters[key];
        if (value === undefined || typeof value !== "string") {
            return undefined;
        }
        return value;
    };

    getMethod = (): HTTPMethod => {
        let rawMethod = (this.event as APIGatewayProxyEvent).httpMethod;
        if (rawMethod !== undefined) {
            return normaliseHttpMethod(rawMethod);
        }
        return normaliseHttpMethod((this.event as APIGatewayProxyEventV2).requestContext.http.method);
    };

    getCookieValue = (key: string): string | undefined => {
        let cookies = (this.event as APIGatewayProxyEventV2).cookies;
        if (
            (this.event.headers === undefined || this.event.headers === null) &&
            (cookies === undefined || cookies === null)
        ) {
            return undefined;
        }
        let value = getCookieValueFromHeaders(this.event.headers, key);
        if (value === undefined && cookies !== undefined && cookies !== null) {
            value = getCookieValueFromHeaders(
                {
                    cookie: cookies.join(";"),
                },
                key
            );
        }
        return value;
    };

    getHeaderValue = (key: string): string | undefined => {
        if (this.event.headers === undefined || this.event.headers === null) {
            return undefined;
        }
        return normalizeHeaderValue(getFromObjectCaseInsensitive(key, this.event.headers));
    };

    getOriginalURL = (): string => {
        let path = (this.event as APIGatewayProxyEvent).path;
        let queryParams = (this.event as APIGatewayProxyEvent).queryStringParameters as { [key: string]: string };
        if (path === undefined) {
            const requestContext = (this.event as APIGatewayProxyEventV2).requestContext;
            path = requestContext.http.path;
            const stage: unknown = requestContext.stage;
            // API Gateway only puts the stage in the path of requests sent to the API's own execute-api host on a
            // named stage. Behind a custom domain (where the API mapping selects the stage) or on the $default stage,
            // the stage is not part of the path, so a path that starts with the stage name was sent like that by the
            // client and we leave it as is.
            // Events from API Gateway and from local emulators (e.g.: SAM local sets domainName to "localhost" and
            // serverless-offline to "offlineContext_domainName") always have domainName and apiId. Only hand-built
            // events (e.g.: in tests) can lack them, and for those we strip the stage whenever it is the first path
            // segment.
            const domainName: unknown = requestContext.domainName;
            const apiId: unknown = requestContext.apiId;
            const stageCanBeInPath =
                typeof domainName !== "string" ||
                typeof apiId !== "string" ||
                domainName.toLowerCase().startsWith(`${apiId.toLowerCase()}.execute-api.`);
            // We only strip the stage if it is a whole path segment
            if (
                typeof stage === "string" &&
                stage !== "" &&
                stage !== "$default" &&
                stageCanBeInPath &&
                (path === `/${stage}` || path.startsWith(`/${stage}/`))
            ) {
                path = path.slice(stage.length + 1) || "/";
            }
            if (queryParams !== undefined && queryParams !== null) {
                // We append the query to the path as is (without parsing the path as part of a URL),
                // so that the path is handled the same way as when there are no query params
                const searchParams = new URLSearchParams();
                Object.keys(queryParams).forEach((el) => searchParams.append(el, queryParams[el]));
                const search = searchParams.toString();
                if (search !== "") {
                    path = path + "?" + search;
                }
            }
        }
        return path;
    };
}

interface SupertokensLambdaEvent extends APIGatewayProxyEvent {
    supertokens: {
        response: {
            headers: { key: string; value: boolean | number | string; allowDuplicateKey: boolean }[];
            cookies: string[];
        };
    };
}

interface SupertokensLambdaEventV2 extends APIGatewayProxyEventV2 {
    supertokens: {
        response: {
            headers: { key: string; value: boolean | number | string; allowDuplicateKey: boolean }[];
            cookies: string[];
        };
    };
}

export class AWSResponse extends BaseResponse {
    private statusCode: number;
    private event: SupertokensLambdaEvent | SupertokensLambdaEventV2;
    private content: string;
    public responseSet: boolean;
    public statusSet: boolean;

    constructor(event: SupertokensLambdaEvent | SupertokensLambdaEventV2) {
        super();
        this.original = event;
        this.event = event;
        this.statusCode = 200;
        this.content = JSON.stringify({});
        this.responseSet = false;
        this.statusSet = false;
        this.event.supertokens = {
            response: {
                headers: [],
                cookies: [],
            },
        };
    }

    sendHTMLResponse = (html: string) => {
        if (!this.responseSet) {
            this.content = html;
            this.setHeader("Content-Type", "text/html", false);
            this.responseSet = true;
        }
    };

    setHeader = (key: string, value: string, allowDuplicateKey: boolean) => {
        this.event.supertokens.response.headers.push({
            key,
            value,
            allowDuplicateKey,
        });
    };

    removeHeader = (key: string) => {
        this.event.supertokens.response.headers = this.event.supertokens.response.headers.filter(
            (header) => header.key.toLowerCase() !== key.toLowerCase()
        );
    };

    setCookie = (
        key: string,
        value: string,
        domain: string | undefined,
        secure: boolean,
        httpOnly: boolean,
        expires: number,
        path: string,
        sameSite: "strict" | "lax" | "none"
    ) => {
        let serialisedCookie = serializeCookieValue(key, value, domain, secure, httpOnly, expires, path, sameSite);
        this.event.supertokens.response.cookies = [
            ...this.event.supertokens.response.cookies.filter((c) => !c.startsWith(key + "=")),
            serialisedCookie,
        ];
    };

    /**
     * @param {number} statusCode
     */
    setStatusCode = (statusCode: number) => {
        if (!this.statusSet) {
            this.statusCode = statusCode;
            this.statusSet = true;
        }
    };

    sendJSONResponse = (content: any) => {
        if (!this.responseSet) {
            this.content = JSON.stringify(content);
            this.setHeader("Content-Type", "application/json", false);
            this.responseSet = true;
        }
    };

    sendResponse = (response?: APIGatewayProxyResult | APIGatewayProxyStructuredResultV2) => {
        if (response === undefined) {
            response = {};
        }
        let headers:
            | {
                  [header: string]: boolean | number | string;
              }
            | undefined = response.headers;
        if (headers === undefined) {
            headers = {};
        }
        let body = response.body;
        let statusCode = response.statusCode;
        if (this.responseSet) {
            statusCode = this.statusCode;
            body = this.content;
        }
        let supertokensHeaders = this.event.supertokens.response.headers;
        let supertokensCookies = this.event.supertokens.response.cookies;
        for (let i = 0; i < supertokensHeaders.length; i++) {
            let currentValue = undefined;
            let currentHeadersSet = Object.keys(headers === undefined ? [] : headers);
            for (let j = 0; j < currentHeadersSet.length; j++) {
                if (currentHeadersSet[j].toLowerCase() === supertokensHeaders[i].key.toLowerCase()) {
                    supertokensHeaders[i].key = currentHeadersSet[j];
                    currentValue = headers[currentHeadersSet[j]];
                    break;
                }
            }
            if (supertokensHeaders[i].allowDuplicateKey && currentValue !== undefined) {
                /**
                    We only want to append if it does not already exist
                    For example if the caller is trying to add front token to the access control exposed headers property
                    we do not want to append if something else had already added it
                */
                if (
                    typeof currentValue !== "string" ||
                    !currentValue.includes(supertokensHeaders[i].value.toString())
                ) {
                    let newValue = `${currentValue}, ${supertokensHeaders[i].value}`;
                    headers[supertokensHeaders[i].key] = newValue;
                }
            } else {
                headers[supertokensHeaders[i].key] = supertokensHeaders[i].value;
            }
        }
        if ((this.event as APIGatewayProxyEventV2).version !== undefined) {
            let cookies = (response as APIGatewayProxyStructuredResultV2).cookies;
            if (cookies === undefined) {
                cookies = [];
            }
            cookies.push(...supertokensCookies);

            let result: APIGatewayProxyStructuredResultV2 = {
                ...(response as APIGatewayProxyStructuredResultV2),
                cookies,
                body,
                statusCode,
                headers,
            };
            return result;
        } else {
            let multiValueHeaders = (response as APIGatewayProxyResult).multiValueHeaders;
            if (multiValueHeaders === undefined) {
                multiValueHeaders = {};
            }
            let headsersInMultiValueHeaders = Object.keys(multiValueHeaders);
            let cookieHeader = headsersInMultiValueHeaders.find((h) => h.toLowerCase() === COOKIE_HEADER.toLowerCase());
            if (cookieHeader === undefined) {
                multiValueHeaders[COOKIE_HEADER] = supertokensCookies;
            } else {
                multiValueHeaders[cookieHeader].push(...supertokensCookies);
            }
            let result: APIGatewayProxyResult = {
                ...(response as APIGatewayProxyResult),
                multiValueHeaders,
                body: body as string,
                statusCode: statusCode as number,
                headers,
            };
            return result;
        }
    };
}

export interface SessionEventV2 extends SupertokensLambdaEventV2 {
    session?: SessionContainerInterface;
}

export interface SessionEvent extends SupertokensLambdaEvent {
    session?: SessionContainerInterface;
}

export const middleware = (handler?: Handler): Handler => {
    return async (event: SessionEvent | SessionEventV2, context: Context, callback: Callback) => {
        let supertokens = SuperTokens.getInstanceOrThrowError();
        let request = new AWSRequest(event);
        let response = new AWSResponse(event);
        const userContext = makeDefaultUserContextFromAPI(request);

        try {
            let result = await supertokens.middleware(request, response, userContext);
            if (result) {
                return response.sendResponse();
            }
            if (handler !== undefined) {
                let handlerResult = await handler(event, context, callback);
                return response.sendResponse(handlerResult);
            }
            /**
             * it reaches this point only if the API route was not exposed by
             * the SDK and user didn't provide a handler
             */
            response.setStatusCode(404);
            response.sendJSONResponse({
                error: `The middleware couldn't serve the API path ${request.getOriginalURL()}, method: ${request.getMethod()}. If this is an unexpected behaviour, please create an issue here: https://github.com/supertokens/supertokens-node/issues`,
            });
            return response.sendResponse();
        } catch (err) {
            await supertokens.errorHandler(err, request, response, userContext);
            if (response.responseSet) {
                return response.sendResponse();
            }
            throw err;
        }
    };
};

export interface AWSFramework extends Framework {
    middleware: (handler?: Handler) => Handler;
}

export const AWSWrapper: AWSFramework = {
    middleware,
    wrapRequest: (unwrapped) => {
        return new AWSRequest(unwrapped);
    },
    wrapResponse: (unwrapped) => {
        return new AWSResponse(unwrapped);
    },
};
