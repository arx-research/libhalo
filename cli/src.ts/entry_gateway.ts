/**
 * LibHaLo - Programmatically interact with HaLo tags from the web browser, mobile application or the desktop.
 * Copyright by Arx Research, Inc., a Delaware corporation
 * License: MIT
 */

import {webcrypto as crypto} from 'crypto';
import express from "express";
import {WebSocket, WebSocketServer} from 'ws';
import {IncomingMessage} from "http";
import queryString from 'query-string';
import nunjucks from "nunjucks";
import {parse} from "url";
import {join as path_join} from 'node:path';
import fs from "fs";

import {parseArgs} from './args_gateway.js';
import {printVersionInfo, getBuildInfo} from "./version.js";
import {dirname, safeWsMessageHandler, saveLog} from "./util.js";
import {clientIPLimitKey, resolveClientIP, TrustedProxies} from "./client_ip.js";
import {Namespace} from "argparse";

const buildInfo = getBuildInfo();

const REQUESTOR_SESS_LIMIT = 10 * 60 * 1000;
const MAX_SESSION_LIMIT = 1000;

const args = parseArgs();

if (!args) {
    process.exit(0);
}

let trustedProxies: TrustedProxies;

try {
    trustedProxies = new TrustedProxies(args.trustedProxies);
} catch (e) {
    console.error('Failed to parse --trusted-proxies: ' + (e as Error).message);
    process.exit(1);
}

if (!Number.isInteger(args.maxSessionsPerIP) || args.maxSessionsPerIP < 0) {
    console.error('The --max-sessions-per-ip must be a non-negative integer.');
    process.exit(1);
}

// number of currently open requestor sessions per client IP address
const sessionsPerIP = new Map<string, number>();

interface SocketState {
    requestor: WebSocket,
    executor: WebSocket | null
    requestUID: null
    reconnects: number
    themeName: string
}

const cachedFiles: Record<string, string> = {};
const sessionIds: Record<string, SocketState> = {};
let cachedStatsObj: unknown | null = null;
let cachedStatsTimestamp: number = +new Date();

const MAX_ORIGIN_LENGTH = 300;

function isOriginTooLong(req: IncomingMessage): boolean {
    const origin = req.headers['origin'];
    return typeof origin === "string" && origin.length > MAX_ORIGIN_LENGTH;
}

function getLoggedOrigin(req: IncomingMessage): string {
    const origin = req.headers['origin'];

    if (typeof origin !== "string" || origin.length === 0) {
        return "Unknown";
    }

    return origin;
}

function loadCachedFile(path: string) {
    if (Object.prototype.hasOwnProperty.call(cachedFiles, path)) {
        return cachedFiles[path];
    }

    const data = fs.readFileSync(path, {encoding: "utf-8"});
    cachedFiles[path] = data;
    return data;
}

function processRequestor(ws: WebSocket, req: IncomingMessage) {
    if (isOriginTooLong(req)) {
        // not a browser, reject the connection without logging the header
        ws.close(4059, "Origin header is too long.");
        return;
    }

    if (Object.keys(sessionIds).length >= MAX_SESSION_LIMIT) {
        ws.close(4053, "Too many connections.");
        return;
    }

    const clientIP = resolveClientIP(req, trustedProxies);
    const limitKey = clientIPLimitKey(clientIP);
    const clientSessions = sessionsPerIP.get(limitKey) ?? 0;

    if (args.maxSessionsPerIP > 0 && clientSessions >= args.maxSessionsPerIP) {
        console.log('Rejected requestor, too many concurrent sessions from IP: ' + clientIP);
        ws.close(4058, "Too many connections from this IP address.");
        return;
    }

    sessionsPerIP.set(limitKey, clientSessions + 1);

    const sessionId = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
    console.log('[' + sessionId + '] Requestor connected. IP: ' + clientIP);

    const log_to_save = {
        event_name: "Requestor connected",
        origin: getLoggedOrigin(req),
        ip: clientIP,
    };
    saveLog(log_to_save);

    sessionIds[sessionId] = {
        "requestor": ws,
        "executor": null,
        "requestUID": null,
        "reconnects": 0,
        "themeName": "default",
    };

    const sobj = sessionIds[sessionId];

    const sessionTimeout = setTimeout(() => {
        ws.close(4080, "Session timed out.");
    }, REQUESTOR_SESS_LIMIT);

    ws.on('error', console.error);

    ws.on('close', function close() {
        clearTimeout(sessionTimeout);

        if (sobj.executor) {
            sobj.executor.close(4051, "Requestor closed the connection.");
        }

        console.log('[' + sessionId + '] Disconnected both sides.');
        delete sessionIds[sessionId];

        const remainingSessions = (sessionsPerIP.get(limitKey) ?? 1) - 1;

        if (remainingSessions > 0) {
            sessionsPerIP.set(limitKey, remainingSessions);
        } else {
            sessionsPerIP.delete(limitKey);
        }
    });

    ws.on('message', safeWsMessageHandler(ws, '[' + sessionId + '] [requestor]', (obj) => {
        if (obj.type === "keepalive") {
            // ignore
            return;
        }

        if (obj.type === "set_theme") {
            if (typeof obj.themeName !== "string" || obj.themeName.length < 3 || !(/^([a-z0-9_]+)$/.test(obj.themeName))) {
                console.log('[' + sessionId + '] Received invalid set_theme packet. Theme name must be at least 3 characters long, and may only contain the following: a-z, 0-9 and _.');
                sobj.requestor.close(4055, "Protocol error on requestor side.");
                return;
            }

            console.log('[' + sessionId + '] Set theme: ' + obj.themeName);
            sobj.themeName = obj.themeName;
            sobj.requestor.send(JSON.stringify({
                "type": "set_theme_ack",
                "uid": obj.uid
            }));
        } else if (obj.type === "request_cmd") {
            if (sobj.requestUID !== null) {
                sobj.requestor.close(4055, "Protocol error on requestor side.");
            } else if (sobj.executor) {
                sobj.requestUID = obj.uid;
                sobj.executor.send(JSON.stringify({
                    "type": "requested_cmd",
                    "payload": obj.payload,
                    "origin": getLoggedOrigin(req)
                }));
                console.log('[' + sessionId + '] Command request sent to executor.');
                const log_to_save = {
                    event_name: "Command request sent to executor",
                    origin: getLoggedOrigin(req),
                    ip: clientIP,
                };
                saveLog(log_to_save);
            } else {
                sobj.requestor.send(JSON.stringify({
                    "uid": obj.uid,
                    "type": "no_executor"
                }));
            }
        }
    }));

    ws.send(JSON.stringify({
        "type": "welcome",
        "sessionId": sessionId,
        "serverVersion": buildInfo
    }));
}

function processExecutor(ws: WebSocket, req: IncomingMessage, sessionId: string) {
    if (!Object.prototype.hasOwnProperty.call(sessionIds, sessionId)) {
        ws.close(4052, "No such session ID.");
        return;
    }

    const sobj = sessionIds[sessionId];
    const ipStr = 'IP: ' + resolveClientIP(req, trustedProxies);

    if (sobj.reconnects > 5) {
        sobj.requestor.close(4055, "Protocol error on executor side: Too many reconnections.");
        ws.close(4062, "Too many reconnections.");
        return;
    }

    if (sobj.executor) {
        sobj.executor.close(4054, "Connection replaced.");
        console.log('[' + sessionId + '] Executor reconnected. ' + ipStr);
    } else {
        console.log('[' + sessionId + '] Executor connected. ' + ipStr);
    }

    sobj.reconnects++;
    sobj.executor = ws;
    sobj.requestUID = null;
    sobj.requestor.send(JSON.stringify({"type": "executor_connected"}));

    ws.on('error', console.error);

    ws.on('close', () => {
        if (sobj.executor !== ws) {
            return;
        }

        sobj.executor = null;
        sobj.requestor.send(JSON.stringify({"type": "executor_disconnected"}));
    });

    ws.on('message', safeWsMessageHandler(ws, '[' + sessionId + '] [executor]', (obj) => {
        if (obj.type === "keepalive") {
            // ignore
            return;
        }

        if (sobj.executor !== ws) {
            return;
        }

        if (obj.type === "executed_cmd") {
            if (sobj.requestUID !== null) {
                sobj.requestor.send(JSON.stringify({
                    "type": "result_cmd",
                    "payload": obj.payload,
                    "uid": sobj.requestUID
                }));
                sobj.requestUID = null;
                console.log('[' + sessionId + '] Command result sent to requestor.');
            }
        } else {
            sobj.requestor.close(4057, "Protocol error on executor side: Invalid message.");
            ws.close(4067, "Invalid message.");
        }
    }));

    ws.send(JSON.stringify({"type": "ping"}));
}

function generateStatsData() {
    const logDir = "./logs/";
    // Maps are used on purpose, the keys (e.g. origin) are client-controlled and could be "__proto__" etc.
    const logs = new Map<string, Array<Record<string, unknown>>>();

    if (fs.existsSync(logDir)) {
        const logFilenames = fs.readdirSync(logDir);

        // Extract raw log data from all log files
        for (const filename of logFilenames) {
            const rawLogs = fs.readFileSync(path_join(logDir, filename), "utf-8");
            // Parse each line of the log file into a JSON object, ignore empty or malformed lines
            const parsedLogs: Array<Record<string, unknown>> = [];

            for (const line of rawLogs.split("\n")) {
                if (line.length === 0) {
                    continue;
                }

                try {
                    const parsed = JSON.parse(line);

                    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                        parsedLogs.push(parsed);
                    }
                } catch (e) {
                    // skip malformed line (e.g. partially written)
                }
            }

            logs.set(filename.replaceAll(".ndjson", ""), parsedLogs);
        }
    }

    // Prepare the data to be rendered
    // Format with example data:
    // {
    //   "2024_9": {
    //     "https://halo-demos.arx.org": {
    //        total_connections: 0,
    //        total_processed_commands: 0,
    //        total_unique_ips: 0
    //      },
    //      ...
    // }
    const data = new Map<
        string,
        Map<
            string,
            {
                total_connections: number;
                total_processed_commands: number;
                total_unique_ips: number;
            }
        >
    >();
    for (const [yyyy_mm, logData] of logs) {
        const uniqueIps = new Map<string, Set<string>>();

        // Add initial records if they don't exist already
        if (!data.has(yyyy_mm)) {
            data.set(yyyy_mm, new Map());
        }

        const monthData = data.get(yyyy_mm)!;

        for (const log of logData) {
            const origin = String(log.origin);

            if (!monthData.has(origin)) {
                monthData.set(origin, {
                    total_connections: 0,
                    total_processed_commands: 0,
                    total_unique_ips: 0,
                });
            }

            const originStats = monthData.get(origin)!;

            // Add IP to the set
            if (!uniqueIps.has(origin)) {
                uniqueIps.set(origin, new Set());
            }

            const originIps = uniqueIps.get(origin)!;
            originIps.add(String(log.ip));

            // Handle different log events
            if (log.event_name === "Requestor connected") {
                originStats.total_connections++;
            } else if (log.event_name === "Command request sent to executor") {
                originStats.total_processed_commands++;
            }

            // Update the total unique IPs
            originStats.total_unique_ips = originIps.size;
        }
    }

    // Flatten the data to be rendered
    const flatData: Array<{
        year: number;
        month: number;
        origin: string;
        total_connections: number;
        total_processed_commands: number;
        total_unique_ips: number;
    }> = [];
    for (const [yyyy_mm, origins] of data) {
        for (const [origin, stats] of origins) {
            const [yyyy, mm] = yyyy_mm.split("_");
            flatData.push({
                year: parseInt(yyyy),
                month: parseInt(mm),
                origin: origin,
                total_connections: stats.total_connections,
                total_processed_commands: stats.total_processed_commands,
                total_unique_ips: stats.total_unique_ips,
            });
        }
    }

    // Sort the flat data by year and month(descending)
    flatData.sort((a, b) => {
        if (a.year === b.year) {
            return b.month - a.month;
        }
        return b.year - a.year;
    });

    return flatData;
}

function createServer(args: Namespace) {
    const app = express();
    const server = app.listen(args.listenPort, args.listenHost);

    const wss = new WebSocketServer({
        noServer: true,
        maxPayload: 6 * 1024 // max packet size - 6 kB
    });

    // inflate: false rejects compressed request bodies (HTTP 415) so untrusted input never reaches
    // the Node.js Brotli decoder (CVE-2026-111497). halo-gateway is set up from sources, so it runs on
    // whatever Node.js version the operator has installed, which may predate the fix (v24.22.1).
    // Compressed request bodies are not needed here, so this can stay regardless.
    app.use(express.urlencoded({extended: false, inflate: false}));
    app.disable('x-powered-by');

    app.use((req, res, next) => {
        res.set('Content-Security-Policy', "frame-ancestors 'none'");
        res.set('X-Frame-Options', 'DENY');
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Referrer-Policy', 'no-referrer');
        next();
    });

    app.use('/assets/static', express.static(dirname + '/assets/static'));
    app.use('/themes', express.static('themes'))

    nunjucks.configure(dirname + '/assets/views', {
        autoescape: true,
        express: app
    });

    app.get('/', (req, res) => {
        res.render('gateway_index.html');
    });

    app.get('/health', (req, res) => {
        res.type('text/plain').send('OK');
    });

    app.get('/e', (req, res) => {
        const sessionId = req.query.id;

        if (!sessionId || typeof sessionId !== 'string') {
            res.status(400).type('text/plain').send('Missing session ID.');
            return;
        }

        const sobj = sessionIds[sessionId]

        if (!sobj) {
            res.status(400).type('text/plain').send('Invalid session ID.');
            return;
        }

        if (sobj.themeName === 'default') {
            res.render('gateway_executor.html');
        } else {
            let data;

            try {
                const filePath = path_join('themes', sobj.themeName, 'gateway_executor.html');

                if (!args.disableCache) {
                    data = loadCachedFile(filePath);
                } else {
                    data = fs.readFileSync(filePath, { encoding: 'utf-8' });
                }
            } catch (e) {
                res.status(400).type('text/plain').send('Invalid theme name.');
                return;
            }

            res.send(data);
        }
    });

    app.get('/ws', (req, res) => {
        res.status(426).type('text/plain').send('Upgrade required');
    });

    if (!args.disableStats) {
        app.get("/stats", (req, res) => {
            const currentTs = +new Date();
            let flatData

            if (cachedStatsObj && currentTs - cachedStatsTimestamp <= 1000 * 60) {
                flatData = cachedStatsObj
            } else {
                flatData = generateStatsData()
                cachedStatsObj = flatData
                cachedStatsTimestamp = +new Date()
            }

            res.render("stats.html", {data: flatData});
        });
    }

    server.on('upgrade', (request, socket, head) => {
        const { pathname } = parse(request.url!);

        if (pathname === "/ws") {
            wss.handleUpgrade(request, socket, head, socket => {
                wss.emit('connection', socket, request);
            });
        } else {
            socket.destroy();
        }
    });

    wss.on('connection', (ws, req) => {
        try {
            const query = req.url!.split('?', 2)[1];
            const qs = queryString.parse(query);

            if (qs.side === "requestor") {
                processRequestor(ws, req);
            } else if (qs.side === "executor") {
                processExecutor(ws, req, qs.sessionId as string);
            } else {
                ws.close(4050, "Invalid query string parameters specified.");
            }
        } catch (e) {
            console.error(e);
            ws.close(4061, "Unhandled exception.");
        }
    });

    console.log('HaLo Gateway server is listening on ' + args.listenHost + ':' + args.listenPort);
}

printVersionInfo();
createServer(args);
