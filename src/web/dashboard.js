'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const zlib = require('node:zlib');
const { DEFAULT_CHAT_CONTEXT_SETTINGS, CHAT_CONTEXT_SETTING_KEYS, normalizeChatContextSettings } = require('../ai/chat-context-settings');
const { parseDashboardAccessConfig, sectionForApiPath, sectionMessageFor } = require('./dashboard-access');

const PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" type="image/webp" href="/assets/filbot-mascot.webp">
<title>FILbot Control</title><style>
:root{color-scheme:dark;--bg:#0b0e13;--panel:#121821;--panel2:#0e141d;--line:#25303d;--muted:#8793a4;--text:#e7edf5;--accent:#a3e635;--blue:#8ba8ff;--red:#fb7185;--amber:#fbbf24;--green:#86efac}
*{box-sizing:border-box}html,body{height:100%;margin:0}body{background:var(--bg);color:var(--text);font:13px/1.42 Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif}
button,input,select{font:inherit}button{cursor:pointer;border:1px solid var(--line);border-radius:8px;padding:7px 10px;background:#192230;color:var(--text);transition:border-color .15s,background .15s}button:hover{border-color:#64748b;background:#202c3b}button:disabled{opacity:.5;cursor:not-allowed}body.visitor-mode button:disabled:not([data-view]):not([data-jump]):not(.bot-session-select):not(#logout):not(#toolBack)::after{content:'⊘';display:inline-block;margin-left:7px;color:#a1a1aa;font-size:13px;font-weight:700;vertical-align:middle}body.visitor-mode input:disabled,body.visitor-mode select:disabled,body.visitor-mode textarea:disabled{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Ccircle cx='12' cy='12' r='9' fill='none' stroke='%23a1a1aa' stroke-width='2'/%3E%3Cpath d='M6 18 18 6' stroke='%23a1a1aa' stroke-width='2'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 8px center;background-size:13px 13px;padding-right:29px}body.visitor-mode .visitor-banner{margin:0 0 12px;padding:8px 11px;border:1px solid #52525b;border-radius:7px;background:#27272a;color:#e4e4e7;font:10px/1.5 ui-monospace,monospace;letter-spacing:.04em}body.visitor-mode .section-access-notice{margin:8px 0;padding:16px;border:1px solid #52525b;border-radius:8px;background:#18181b;color:#e4e4e7;font-size:12px;line-height:1.6;white-space:pre-wrap}button.primary{background:var(--accent);border-color:var(--accent);color:#15200a;font-weight:700}button.icon{width:32px;height:32px;padding:0;display:grid;place-items:center;font-size:16px}
input,select{min-width:0;color:var(--text);background:#0b1119;border:1px solid #303b4b;border-radius:8px;padding:8px 10px;outline:none}
input[type=number]{appearance:textfield;-moz-appearance:textfield}input[type=number]::-webkit-inner-spin-button,input[type=number]::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.packet-unit-field{display:flex;align-items:stretch;gap:5px;min-width:0}.packet-unit-field input{flex:1;width:0;min-width:0}.packet-unit-field select{flex:0 0 62px;width:62px;padding:7px 5px;text-align:center;font-size:10px;font-weight:700;color:#c5d2e3;background:#172230;border-color:#35465b;border-radius:7px}input:focus{border-color:#7da9ff;box-shadow:0 0 0 2px #7da9ff20}
.hidden{display:none!important}.muted{color:var(--muted)}.small{font-size:11px;color:var(--muted)}.eyebrow{font-size:10px;letter-spacing:.13em;text-transform:uppercase;color:var(--accent);font-weight:750}
.shell{display:grid;grid-template-columns:174px minmax(0,1fr);height:100dvh;min-height:0;overflow:hidden}.main{position:relative}.section-lock-overlay{position:absolute;inset:0;z-index:30;display:grid;place-items:center;padding:24px;background:rgba(4,7,12,.48);backdrop-filter:none;-webkit-backdrop-filter:none}.section-lock-overlay.hidden{display:none!important}.section-lock-card{width:min(440px,100%);padding:28px 26px;border:1px solid #ef4444;border-radius:15px;background:#121821;box-shadow:0 24px 90px #000b,0 0 0 1px #ef444422;text-align:center}.section-lock-icon{width:46px;height:46px;margin:0 auto 13px;display:grid;place-items:center;border:1px solid #ef444477;border-radius:13px;background:#7f1d1d55;color:#f87171}.section-lock-icon svg{width:25px;height:25px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.section-lock-card .eyebrow{color:#f87171}.section-lock-message{margin:11px 0 0;color:#fee2e2;font-size:14px;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere}.nav-lock{margin-left:auto;display:inline-flex;align-items:center;color:#f87171;flex:0 0 auto}.nav-lock svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}.side{display:flex;flex-direction:column;min-height:0;background:#0e131b;border-right:1px solid var(--line);padding:15px 11px}.brand{display:flex;align-items:center;gap:9px;font-size:14px;font-weight:780;letter-spacing:.01em;padding:1px 5px 16px}.mark{flex:0 0 29px;width:29px;height:29px;border-radius:9px;background:var(--accent);color:#15200a;display:grid;place-items:center;font-weight:950}.brand-sub{display:block;color:var(--muted);font-size:9px;letter-spacing:.12em;font-weight:650;margin-top:1px}.sub{color:#667386;font-size:9px;letter-spacing:.13em;text-transform:uppercase;padding:10px 8px 6px}.nav{display:grid;gap:3px}.nav button{display:flex;align-items:center;gap:9px;text-align:left;background:transparent;border-color:transparent;color:#9daabd;padding:8px 9px;font-size:12px}.nav button .ico{width:18px;height:18px;flex:0 0 18px;display:grid;place-items:center;color:#8290a4}.nav button .nav-icon{display:block;width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}.nav button.active{background:#1b2735;border-color:#2a3a4e;color:#f5f8fc}.nav button.active .ico{color:var(--accent)}
.bot-session-list{gap:4px;max-height:34vh;overflow:auto}
.bot-session-row{display:flex;align-items:center;gap:3px}
.bot-session-select{min-width:0;flex:1;display:flex;align-items:center;gap:7px;overflow:hidden;padding:7px 6px;font-size:11px}
.bot-session-select .bot-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bot-session-select .bot-dot,.overview-bot-card .bot-dot{width:8px;height:8px;flex:0 0 8px;border-radius:50%;background:var(--red)}
.bot-session-select .bot-dot.connected,.overview-bot-card .bot-dot.connected{background:var(--green);box-shadow:0 0 8px #86efac66}
.bot-session-select .bot-dot.connecting,.overview-bot-card .bot-dot.connecting{background:var(--amber);box-shadow:0 0 8px #fbbf2466}
.bot-session-select .bot-dot.waiting,.overview-bot-card .bot-dot.waiting{background:var(--amber);box-shadow:0 0 9px #fbbf2480;animation:botStatusBlink .9s steps(2,end) infinite}
.bot-session-select .bot-dot.offline,.overview-bot-card .bot-dot.offline{background:var(--red);box-shadow:0 0 8px #fb718566}
@keyframes botStatusBlink{0%,49%{opacity:1;box-shadow:0 0 9px #fbbf2480}50%,100%{opacity:.22;box-shadow:0 0 1px #fbbf2422}}
@media(prefers-reduced-motion:reduce){.bot-session-select .bot-dot.waiting,.overview-bot-card .bot-dot.waiting,.overview-state-pill.waiting .dot{animation:none;outline:1px solid #fbbf24;outline-offset:2px}}
.bot-session-row.active .bot-session-select{background:#1b2735;border-color:#2a3a4e;color:#f5f8fc}
.bot-remove{flex:0 0 25px;width:25px;padding:3px;color:#8a98ab;background:transparent}
.add-bot-button{width:100%;margin-top:5px;border-style:dashed;background:transparent;color:#a6b3c5;font-size:11px}
.side .sub.bot-sub{display:flex;align-items:center;justify-content:space-between}
.overview-kpis{grid-template-columns:repeat(4,minmax(0,1fr))}
.overview-layout{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(260px,.75fr);gap:10px;margin-top:10px}
.overview-card{min-width:0}
.overview-selected-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}
.overview-selected-title{font-size:14px;font-weight:750;margin:2px 0 0;overflow-wrap:anywhere}
.overview-selected-subtitle{font-size:10px;color:var(--muted);margin-top:3px;overflow-wrap:anywhere}
.overview-state-pill{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--line);border-radius:99px;background:#0d141d;padding:6px 9px;font-size:10px;font-weight:750;white-space:nowrap}
.overview-state-pill .dot{width:7px;height:7px;border-radius:50%;background:var(--red)}
.overview-state-pill.connected .dot{background:var(--green);box-shadow:0 0 8px #86efac66}
.overview-state-pill.connecting .dot{background:var(--amber);box-shadow:0 0 8px #fbbf2466}
.overview-state-pill.waiting .dot{background:var(--amber);box-shadow:0 0 9px #fbbf2480;animation:botStatusBlink .9s steps(2,end) infinite}
.overview-state-pill.offline .dot{background:var(--red);box-shadow:0 0 8px #fb718566}
.overview-metric-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}
.overview-metric{min-width:0;padding:10px;border:1px solid #25303d;border-radius:8px;background:#0d141d}
.overview-metric .label{font-size:9px;letter-spacing:.08em;text-transform:uppercase}
.overview-metric .value{font-size:13px;font-weight:680;letter-spacing:0;margin:5px 0 0;line-height:1.45;overflow-wrap:anywhere}
.overview-bot-list{display:grid;gap:6px;max-height:410px;overflow:auto}
.overview-bot-card{width:100%;min-width:0;display:flex;align-items:center;gap:9px;text-align:left;padding:9px;background:#0d141d;border:1px solid #263342;border-radius:8px}
.overview-bot-card:hover{background:#172231;border-color:#53657c}
.overview-bot-card.active{background:#192637;border-color:#6b83a2}
.overview-bot-card .overview-bot-copy{display:grid;gap:3px;min-width:0;flex:1}
.overview-bot-card .overview-bot-name{font-size:11px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.overview-bot-card .overview-bot-server{font-size:9px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.overview-bot-card .overview-bot-state{flex:0 0 auto;font-size:9px;font-weight:750;letter-spacing:.04em}
.overview-bot-card.connected .overview-bot-state{color:var(--green)}
.overview-bot-card.connecting .overview-bot-state,.overview-bot-card.waiting .overview-bot-state{color:var(--amber)}
.overview-bot-card.offline .overview-bot-state{color:#fda4af}
.overview-diagnostics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.overview-diagnostic{min-width:0;padding:10px;border:1px solid #25303d;border-radius:8px;background:#0d141d}
.overview-diagnostic .label{font-size:9px;text-transform:uppercase;letter-spacing:.08em}
.overview-diagnostic strong{display:block;margin-top:5px;font-size:11px;line-height:1.5;overflow-wrap:anywhere}
 .overview-proxy-card{border-color:#344252;background:#151e29;box-shadow:inset 3px 0 0 #a3e63522}
 .overview-proxy-state{display:inline-flex;align-items:center;border:1px solid #354354;border-radius:99px;padding:5px 8px;color:#a8b7ca;font-size:9px;font-weight:800;letter-spacing:.08em;white-space:nowrap}
 .overview-proxy-state.ready{border-color:#86efac55;color:#86efac;background:#14532d22}
 .overview-proxy-state.monitoring{border-color:#fbbf2455;color:#fbbf24;background:#78350f22}
 .overview-proxy-state.empty{border-color:#fb718555;color:#fda4af;background:#7f1d1d22}
 .overview-proxy-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
 .overview-proxy-stat{display:grid;gap:4px;min-width:0;padding:11px 12px;border:1px solid #2a3746;border-radius:9px;background:#0b121a}
 .overview-proxy-stat span{font-size:9px;color:#9aa8bb;text-transform:uppercase;letter-spacing:.09em}
 .overview-proxy-stat strong{font-size:22px;line-height:1.15;font-weight:780;letter-spacing:-.04em}
 .overview-proxy-stat small{font-size:9px;color:#76869a;overflow-wrap:anywhere}
 .overview-proxy-footer{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:9px;color:#8594a8;font-size:9px}
@media(max-width:900px){.overview-layout{grid-template-columns:1fr}.overview-bot-list{max-height:260px}}
@media(max-width:600px){.overview-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.overview-metric-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.overview-diagnostics{grid-template-columns:1fr}.overview-proxy-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.overview-proxy-card .section-head{flex-direction:column}.overview-proxy-footer{flex-direction:column}}
.main .view.packet-view{overflow:auto}
.packet-layout{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(230px,.8fr);gap:12px}
.packet-card{background:var(--panel);border:1px solid var(--line);border-radius:11px;padding:14px;min-width:0}
.packet-form{display:grid;gap:10px}
.packet-form label{display:grid;gap:5px;color:#aebbd0;font-size:11px}
.packet-form textarea{width:100%;min-height:180px;resize:vertical;color:var(--text);background:#0b1119;border:1px solid #303b4b;border-radius:8px;padding:10px;font:11px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}
.packet-controls{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.packet-pool-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.packet-pool-grid label{display:grid;gap:5px;color:#aebbd0;font-size:11px}.packet-pool-grid select[multiple]{min-height:112px;padding:7px}.packet-pool-note{font-size:10px;color:var(--muted);line-height:1.55}.packet-pool-status{margin-top:10px}
.packet-actions{display:flex;gap:7px;flex-wrap:wrap}.packet-file-tools{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.packet-file-status{font-size:10px;color:var(--muted);overflow-wrap:anywhere}.packet-generator{border:1px solid #303b4b;border-radius:8px;padding:10px;background:#0d131b}.packet-generator summary{cursor:pointer;color:#d4dce8;font-size:12px;font-weight:650}.packet-generator-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin-top:10px}.packet-generator textarea{min-height:120px}.packet-generator-note{font-size:10px;color:var(--muted);line-height:1.5}
.packet-status{white-space:pre-wrap;overflow-wrap:anywhere;min-height:80px;padding:10px;border:1px solid #25303d;border-radius:8px;background:#0b1119;color:#b8c5d6;font:11px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}
.modal{position:fixed;inset:0;z-index:20;display:grid;place-items:center;padding:16px;background:#03070dcc}
.modal.hidden{display:none!important}
.modal-card{width:min(560px,100%);max-height:90dvh;overflow:auto;background:#111923;border:1px solid #354256;border-radius:14px;padding:17px;box-shadow:0 20px 70px #0009}
.modal-card h2{margin:0 0 6px;font-size:16px}
.modal-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.modal-form label{display:grid;gap:5px;color:#aebbd0;font-size:11px}
.modal-form input,.modal-form textarea{width:100%}
.modal-form textarea{min-height:100px;resize:vertical;color:var(--text);background:#0b1119;border:1px solid #303b4b;border-radius:8px;padding:9px;font:11px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}
.modal-form .wide{grid-column:1/-1}
.modal-actions{display:flex;justify-content:flex-end;gap:7px;margin-top:12px}
@media(max-width:900px){.shell{grid-template-columns:154px minmax(0,1fr)}.packet-layout{grid-template-columns:1fr}}
@media(max-width:600px){.shell{grid-template-columns:116px minmax(0,1fr)}.side{padding:10px 6px}.bot-session-select{font-size:10px}.bot-remove{flex-basis:22px;width:22px}.modal-form,.packet-controls,.packet-generator-grid{grid-template-columns:1fr}}
.sidefoot{margin-top:auto;padding:12px 8px 2px;color:#59677a;font-size:9px;line-height:1.5}
.main{min-width:0;min-height:0;height:100dvh;display:flex;flex-direction:column;padding:10px 14px 12px;overflow:hidden}.top{flex:0 0 42px;display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid #202936;padding:0 1px 9px;margin-bottom:10px}.top-left{min-width:0;display:flex;align-items:center;gap:10px}.page-title{font-size:16px;font-weight:720;letter-spacing:-.025em;margin:0;white-space:nowrap}.page-subtitle{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.top-actions{display:flex;align-items:center;gap:7px;flex-shrink:0}.pill{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:99px;background:#121a25;color:#b9c5d5;padding:5px 8px;font-size:10px;white-space:nowrap}.dot{width:6px;height:6px;border-radius:50%;background:#738096}.dot.live{background:var(--accent);box-shadow:0 0 9px #a3e63577}.refresh-spin{animation:spin .7s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
.view{flex:1;min-height:0;overflow:auto}.view.console-view{overflow:hidden;display:flex;flex-direction:column}
.console-grid{display:grid;grid-template-columns:minmax(0,1.06fr) minmax(0,.94fr);gap:10px;flex:1;min-height:0}.console-card{min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line);border-radius:11px;overflow:hidden}.console-head{height:38px;flex:0 0 38px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 10px;border-bottom:1px solid var(--line);background:#151e29}.console-heading{display:flex;align-items:center;gap:7px;font-size:12px;font-weight:700}.count{font-size:10px;color:#9ba9bc;background:#202b39;border:1px solid #2c3949;border-radius:99px;padding:2px 6px}.head-actions{display:flex;align-items:center;gap:5px}.copy-feed{width:26px;height:26px;flex:0 0 26px;padding:0;display:grid;place-items:center;border-radius:6px;background:transparent;color:#9eafc4;font-size:13px}.copy-feed:hover{color:var(--accent);border-color:#52657e;background:#1a2634}.filter{font-size:10px;padding:4px 7px;border-radius:6px;background:transparent;color:var(--muted)}.filter.active{background:#263548;border-color:#42556d;color:#eef3f9}.feed{flex:1;min-height:0;overflow:auto;padding:7px 8px;background:#0b1119;scrollbar-width:thin;scrollbar-color:#374354 transparent}.feed-empty{height:100%;min-height:120px;display:grid;place-items:center;color:#667487;font-size:11px}.chat-row,.event-row{display:flex;align-items:flex-start;gap:8px;padding:5px 4px;border-bottom:1px solid #1b2531;min-width:0}.chat-row:last-child,.event-row:last-child{border-bottom:0}.feed-time{flex:0 0 57px;color:#65758a;font:10px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;padding-top:1px}.chat-body,.event-body{min-width:0;overflow-wrap:anywhere;white-space:pre-wrap;font-size:11.5px;line-height:1.48;color:#d9e1eb}.chat-speaker{color:#a8c1ff;font-weight:700;margin-right:5px}.event-tag{flex:0 0 auto;min-width:42px;text-align:center;font-size:9px;line-height:1.6;border-radius:4px;padding:1px 4px;background:#202b39;color:#9eb0c7}.event-row.warn .event-tag{background:#392e16;color:var(--amber)}.event-row.error .event-tag{background:#3a2028;color:#fda4af}.event-row.success .event-tag{background:#173128;color:var(--green)}.event-row.warn .event-body{color:#f3dfb2}.event-row.error .event-body{color:#fecdd3}
.command-dock{flex:0 0 auto;margin-top:9px;border:1px solid var(--line);border-radius:10px;background:#111923;padding:7px}.console-form{display:flex;gap:7px}.console-form input{flex:1;font-size:12px;padding:9px 10px}.console-form button{font-size:11px;padding:7px 12px;white-space:nowrap}.command-hints{display:flex;align-items:center;gap:6px;padding:6px 2px 0;overflow:auto;white-space:nowrap}.hint{font:10px ui-monospace,SFMono-Regular,Consolas,monospace;color:#93a1b4;background:#192330;border:1px solid #283647;border-radius:5px;padding:3px 6px;cursor:pointer}.hint:hover{color:var(--text);border-color:#61748c}.command-directory{max-height:210px;overflow:auto;margin-top:7px;padding:7px;border-top:1px solid #25303d;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px}.command-directory.hidden{display:none!important}.command-item{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;padding:5px 7px;border:1px solid #263445;border-radius:6px;background:#141e2a;text-align:left}.command-item code{font:10px ui-monospace,SFMono-Regular,Consolas,monospace;color:#dbe5f2;overflow-wrap:anywhere}.command-item span{font-size:9px;color:#8291a5;text-align:right}.command-item:hover{border-color:#64748b}
.section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:9px}.section-title{font-size:14px;font-weight:720;margin:0}.section-note{font-size:11px;color:var(--muted);margin-top:2px}.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px;min-width:0}.stat{padding:10px 12px}.label{font-size:10px;color:var(--muted)}.value{font-size:19px;font-weight:740;letter-spacing:-.035em;margin:4px 0 1px;overflow-wrap:anywhere}.stat .small{font-size:10px}.split{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);gap:9px;margin-top:9px}.row{display:flex;align-items:center;justify-content:space-between;gap:9px;padding:8px 0;border-bottom:1px solid #222d3a;font-size:11px}.row:last-child{border-bottom:0}.row strong{font-size:11px;text-align:right}.actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.actions button{font-size:11px;padding:7px 9px}.motion-desc{font-size:11px;color:var(--muted);margin:7px 0 2px;max-width:680px}.section{margin-top:10px}
.files-toolbar{display:flex;align-items:center;gap:7px}.files-toolbar input{width:min(230px,40vw);font-size:11px;padding:7px 9px}.file-table{width:100%;border-collapse:collapse;font-size:11px}.file-table th{text-align:left;color:#8190a4;font-weight:600;font-size:10px;padding:8px 9px;border-bottom:1px solid var(--line)}.file-table td{padding:7px 9px;border-bottom:1px solid #202a36}.file-table tr:last-child td{border-bottom:0}.file-name{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;color:#dce5f1;overflow-wrap:anywhere}.file-table button{font-size:10px;padding:4px 7px}.file-table .size,.file-table .date{color:var(--muted);white-space:nowrap}.table-wrap{overflow:auto;max-height:calc(100dvh - 125px)}
.backup-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(250px,.65fr);gap:9px}.backup-card h3{margin:0 0 5px;font-size:12px}.backup-card p{font-size:11px;color:var(--muted);margin:0 0 12px;max-width:700px}.tag-list{display:flex;gap:5px;flex-wrap:wrap;margin:8px 0}.tag{border:1px solid #2a394a;border-radius:6px;padding:4px 6px;font-size:10px;color:#aab8ca;background:#151e29}.codebox{width:min(380px,calc(100vw - 28px));margin:12vh auto;background:var(--panel);border:1px solid var(--line);padding:22px;border-radius:14px;box-shadow:0 24px 70px #0009}.codebox .brand{padding:0}.codebox input{width:100%;margin:12px 0;font-size:15px}.toast{position:fixed;right:14px;bottom:14px;z-index:10;background:#202b3b;border:1px solid #35445a;border-radius:9px;padding:9px 12px;max-width:min(360px,calc(100vw - 28px));font-size:11px;box-shadow:0 10px 35px #0009}.logs-toolbar{display:flex;align-items:center;gap:7px;min-width:0}.logs-toolbar select{max-width:min(440px,44vw);min-width:190px;font-size:11px;padding:7px 9px}.logs-toolbar input{width:min(210px,24vw);font-size:11px;padding:7px 9px}.log-card{display:flex;flex-direction:column;height:calc(100dvh - 125px);min-height:260px;padding:0!important;overflow:hidden}.log-card-head{flex:0 0 auto;display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 11px;background:#151e29;border-bottom:1px solid var(--line);font-size:11px}.log-card-head strong{min-width:0;overflow-wrap:anywhere}.log-content{flex:1;min-height:0;overflow:auto;padding:8px;background:#0b1119;scrollbar-width:thin;scrollbar-color:#374354 transparent}.log-empty{height:100%;min-height:160px;display:grid;place-items:center;color:#667487;font-size:11px}.log-entry{padding:7px 6px;border-bottom:1px solid #1b2531}.log-entry:last-child{border-bottom:0}.log-entry-head{display:flex;align-items:flex-start;gap:8px;min-width:0}.copy-log{flex:0 0 25px;width:25px;height:24px;padding:0;border-radius:5px;font-size:13px;color:#aab8ca;background:#151e29}.copy-log:hover{color:var(--accent)}.log-time{flex:0 0 78px;color:#718096;font:10px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace}.log-level{flex:0 0 50px;text-align:center;border-radius:4px;padding:1px 4px;background:#202b39;color:#a8b7cc;font-size:9px}.log-entry.warn .log-level{background:#392e16;color:var(--amber)}.log-entry.error .log-level,.log-entry.fatal .log-level{background:#3a2028;color:#fda4af}.log-entry-main{min-width:0;overflow-wrap:anywhere;font-size:11px;line-height:1.5}.log-subsystem{color:#8ea0b8;margin-right:6px}.log-event{font-weight:700;color:#e5edf7}.log-detail{margin:5px 0 0 86px;color:#8998ab;font-size:10px}.log-detail summary{cursor:pointer;user-select:none}.log-detail-body{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:5px;padding:7px;background:#111923;border:1px solid #25303d;border-radius:6px;color:#b9c7d8;font:10px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}.danger{color:var(--red)}
.tool-toolbar{display:flex;align-items:center;gap:7px}.tool-toolbar input{width:min(280px,38vw);font-size:11px;padding:7px 9px}.tool-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}.tool-card{display:flex;flex-direction:column;align-items:flex-start;gap:7px;min-height:132px;padding:12px;background:var(--panel);border:1px solid var(--line);border-radius:10px;text-align:left}.tool-card:hover{border-color:#64748b;transform:translateY(-1px)}.tool-card-top{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%}.tool-open{padding:0;border:0;background:transparent;color:inherit;text-align:left;box-shadow:none}.tool-open:hover{border:0;transform:none}.tool-toggle{min-width:58px;padding:4px 8px;font-size:10px}.tool-toggle.on{color:var(--green);border-color:#2b4a3e}.tool-toggle.off{color:var(--red);border-color:#59333b}.tool-disabled{opacity:.62}.tool-access-control{display:flex;align-items:center;gap:7px;margin-top:auto;padding-top:3px;color:var(--muted);font-size:10px}.tool-access-control select{max-width:145px;font-size:10px;padding:4px 7px}.tool-name{font:600 11px ui-monospace,SFMono-Regular,Consolas,monospace;color:#e4edf8;overflow-wrap:anywhere}.tool-card p{font-size:11px;line-height:1.45;color:#9aa8bb;margin:0}.tool-badge{display:inline-flex;align-items:center;border:1px solid #2c3949;border-radius:99px;padding:2px 6px;font-size:9px;color:#a8b7cc;white-space:nowrap}.tool-badge.read{color:var(--green);border-color:#2b4a3e}.tool-badge.action{color:var(--amber);border-color:#554624}.tool-detail-head{display:flex;align-items:center;gap:9px;margin-bottom:9px}.tool-detail-head button{font-size:11px}.tool-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(260px,.78fr);gap:10px}.tool-panel{min-width:0}.tool-panel h3{font-size:12px;margin:0 0 7px}.tool-description{font-size:11px;color:#a7b5c8;line-height:1.55;margin:6px 0 12px}.tool-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.tool-field{display:flex;flex-direction:column;gap:5px;min-width:0}.tool-field.wide{grid-column:1/-1}.tool-field label{font-size:10px;color:#aab8ca}.tool-field input,.tool-field textarea{width:100%;font-size:11px}.tool-field textarea{min-height:88px;resize:vertical;font:10px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;background:#0b1119;color:var(--text);border:1px solid #303b4b;border-radius:8px;padding:8px}.tool-actions{display:flex;align-items:center;gap:8px;margin-top:12px}.tool-result{min-height:190px;max-height:calc(100dvh - 250px);overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:10px;background:#0b1119;border:1px solid #25303d;border-radius:8px;color:#d4dfed;font:10px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}.tool-empty{padding:18px;border:1px dashed #354253;border-radius:9px;color:#8492a6;font-size:11px;text-align:center}
@media(max-width:980px){.shell{grid-template-columns:150px minmax(0,1fr)}.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.console-grid{grid-template-columns:1fr 1fr}.page-subtitle{display:none}}
@media(max-width:720px){.shell{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr)}.side{padding:7px 10px;border-right:0;border-bottom:1px solid var(--line)}.brand{padding:0 4px 5px}.brand .mark{width:25px;height:25px;flex-basis:25px;border-radius:7px}.sub,.sidefoot{display:none}.nav{display:flex;gap:4px;overflow:auto}.nav button{padding:6px 8px;white-space:nowrap;font-size:11px}.main{height:auto;min-height:0;padding:8px 9px 9px}.top{flex-basis:37px;margin-bottom:8px}.pill{padding:4px 6px}.top-actions{gap:4px}.console-grid{grid-template-columns:1fr;grid-template-rows:minmax(170px,1fr) minmax(170px,1fr);gap:7px}.view.console-view{overflow:auto}.console-view .console-grid{height:calc(100dvh - 232px);min-height:350px;flex:0 0 auto}.console-card{min-height:170px}.command-dock{position:sticky;bottom:0}.split,.backup-layout{grid-template-columns:1fr}.grid{gap:6px}.stat{padding:8px}.value{font-size:17px}.card{padding:10px}.section-head{align-items:flex-start}.files-toolbar input{width:135px}.logs-toolbar{flex-wrap:wrap;width:100%}.logs-toolbar select{max-width:100%;min-width:145px;flex:1}.logs-toolbar input{width:auto;flex:1;min-width:110px}.log-card{height:calc(100dvh - 205px);min-height:280px}.log-time{flex-basis:60px}.log-detail{margin-left:68px}.table-wrap{max-height:calc(100dvh - 180px)}.tool-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.tool-layout{grid-template-columns:1fr}.tool-result{max-height:360px}.tool-fields{grid-template-columns:1fr}}
@media(max-width:400px){.page-title{font-size:14px}.top-actions .pill{max-width:92px;overflow:hidden}.console-form button{padding:7px 8px}.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.feed-time{flex-basis:49px}.chat-body,.event-body{font-size:10.5px}}

.dev-tool-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}
.dev-tool-card{display:flex;flex-direction:column;align-items:flex-start;gap:7px;min-height:132px;padding:12px;background:var(--panel);border:1px solid var(--line);border-radius:10px;text-align:left}
.dev-tool-card:disabled{opacity:.55;cursor:not-allowed}
.dev-tool-card-top{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%}
.dev-tool-title{font-size:12px;font-weight:720}
.dev-tool-tag{font-size:9px;padding:2px 6px;border-radius:99px;border:1px solid #35465a;color:#aab8ca;background:#182331}
.dev-tool-tag.sensitive{border-color:#6b4a2a;color:#f5c27a;background:#2e2418}
.dev-tool-detail-head{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.dev-tool-detail-head button{font-size:11px}
.dev-tool-layout{display:grid;grid-template-columns:minmax(260px,.78fr) minmax(0,1.22fr);gap:10px;align-items:start}
.dev-tool-panel{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px;min-width:0}
.dev-tool-panel h3{margin:0 0 5px;font-size:12px}
.dev-tool-fields{display:grid;grid-template-columns:1fr;gap:9px;margin:12px 0}
.dev-tool-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.dev-tool-field label{font-size:10px;color:#aab8ca}
.dev-tool-field input,.dev-tool-field select{width:100%;font-size:11px}
.dev-player-row{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.dev-check{display:flex;align-items:flex-start;gap:8px;font-size:10px;color:#c3cedc}
.dev-check input{margin-top:2px}
.dev-tool-warning{margin-top:9px;padding:9px;border:1px solid #5b492d;border-radius:8px;background:#282116;color:#f2d5a5;font-size:10px;line-height:1.55}
.dev-tool-scope{font:10px ui-monospace,SFMono-Regular,Consolas,monospace;color:#93a5ba;overflow-wrap:anywhere;margin-top:8px}
.dev-tool-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
.dev-tool-result{min-height:190px;max-height:calc(100dvh - 260px);overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:10px;background:#0b1119;border:1px solid #25303d;border-radius:8px;color:#d4dfed;font:10px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}
@media(max-width:980px){.dev-tool-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:720px){.dev-tool-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.dev-tool-layout{grid-template-columns:1fr}.dev-tool-result{max-height:360px}.dev-player-row{grid-template-columns:1fr}}
@media(max-width:400px){.dev-tool-grid{grid-template-columns:1fr}}
/* suGuard-inspired visual system */
:root{color-scheme:dark;--bg:#09090b;--panel:#18181b;--panel2:#202024;--line:#2b2b30;--muted:#a1a1aa;--text:#fafafa;--accent:#e4e4e7;--blue:#a1a1aa;--red:#f87171;--amber:#fbbf24;--green:#4ade80}
body{background:#09090b;color:#fafafa;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;letter-spacing:-.01em}
button,input,select,textarea{font:inherit}button{border-radius:6px;transition:background .14s,border-color .14s,color .14s}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid #d4d4d8;outline-offset:2px}
.shell,.main{background:#09090b}.side{background:#111114;border-right:1px solid #29292e}.side .brand{border-bottom:1px solid #29292e;padding:19px 17px}
.mark{background:#e4e4e7!important;color:#111114!important;border-radius:6px!important}
.nav button{border-radius:5px;color:#a1a1aa}.nav button:hover{background:#202024;color:#fafafa}.nav button.active{background:#27272a;border:1px solid #3f3f46;color:#fafafa}.nav button.active .ico{color:#fafafa}
.sub{color:#71717a}.bot-session-row.active .bot-session-select{background:#27272a;border-color:#3f3f46}.add-bot-button{border-color:#3f3f46;color:#d4d4d8}.top{border-bottom:1px solid #27272a}
.panel,.card,.packet-card,.tool-card,.settings-card{background:#18181b;border:1px solid #2b2b30;border-radius:7px;box-shadow:none}
button.primary,.primary{background:#e4e4e7!important;border:1px solid #e4e4e7!important;color:#09090b!important;font-weight:650}button.primary:hover,.primary:hover{background:#fff!important}
input,select,textarea{background:#111114!important;border:1px solid #3f3f46!important;border-radius:5px!important;color:#fafafa!important}input::placeholder,textarea::placeholder{color:#71717a}
th{color:#a1a1aa;text-transform:uppercase;letter-spacing:.07em;font-size:10px}td,th{border-bottom:1px solid #27272a}tr:hover td{background:#202024}
.login-screen{position:fixed;inset:0;z-index:10000;display:grid;grid-template-columns:minmax(300px,1fr) minmax(420px,1fr);background:#09090b;min-height:100dvh}
.login-aside{padding:42px clamp(28px,6vw,88px);display:flex;flex-direction:column;justify-content:space-between;border-right:1px solid #27272a;background:#101013}
.login-brand{display:flex;align-items:center;gap:12px;font-size:15px;font-weight:700;letter-spacing:-.03em}.login-mark,.login-card-mark{display:grid;place-items:center;width:34px;height:34px;border-radius:7px;background:#e4e4e7;color:#09090b;font-weight:900;font-size:18px}
.login-brand-sub{display:block;color:#71717a;font-size:9px;letter-spacing:.15em;font-weight:600;margin-top:3px}
.login-aside-copy{max-width:510px;margin:80px 0}.login-eyebrow,.login-kicker{display:flex;align-items:center;gap:9px;color:#a1a1aa;font-size:10px;font-weight:650;letter-spacing:.15em}
.status-pulse{width:7px;height:7px;border-radius:50%;background:#4ade80;box-shadow:0 0 0 4px #4ade801c}
.login-aside-copy h1{font-size:clamp(38px,5vw,68px);line-height:1.04;letter-spacing:-.065em;margin:24px 0 18px;font-weight:700}.login-aside-copy h1 span{color:#a1a1aa}.login-aside-copy p{max-width:390px;color:#a1a1aa;font-size:14px;line-height:1.8}
.login-aside-foot{display:flex;justify-content:space-between;gap:18px;color:#71717a;font:9px ui-monospace,monospace;letter-spacing:.1em}
.login-main{display:flex;align-items:center;justify-content:center;padding:36px 28px;position:relative}.login-card{width:min(100%,390px);padding:0}.login-card-mark{width:42px;height:42px;margin-bottom:32px}.login-kicker{margin-bottom:13px}.login-card h2{font-size:28px;letter-spacing:-.045em;margin:0 0 8px}.login-description{color:#a1a1aa;font-size:13px;margin:0 0 30px}
.login-label{display:block;color:#d4d4d8;font-size:11px;font-weight:600;margin-bottom:9px}.login-input-wrap{display:flex;align-items:center;gap:10px;border:1px solid #3f3f46;background:#111114;border-radius:6px;padding:0 12px}.login-input-wrap:focus-within{border-color:#a1a1aa;box-shadow:0 0 0 3px #a1a1aa18}.login-input-wrap>span{color:#71717a;font-size:18px}.login-input-wrap input{border:0!important;outline:0!important;box-shadow:none!important;padding:14px 0;min-width:0;width:100%;background:transparent!important}
.login-submit{width:100%;margin-top:16px;padding:13px 15px;display:flex;align-items:center;justify-content:space-between;border-radius:6px}.login-error{min-height:20px;margin-top:9px}
.login-security{display:flex;gap:12px;align-items:center;margin-top:28px;padding:14px;border:1px solid #29292e;border-radius:6px;color:#a1a1aa;font-size:10px;line-height:1.6}.login-security strong{color:#e4e4e7;font-size:11px}.login-lock{color:#d4d4d8;font-size:17px}
.login-fallback{margin-top:17px;color:#71717a;font-size:10px;line-height:1.6}.login-copyright{position:absolute;bottom:25px;color:#52525b;font:9px ui-monospace,monospace;letter-spacing:.12em}
@media(max-width:850px){.login-screen{grid-template-columns:1fr}.login-aside{display:none}.login-main{min-height:100dvh}.login-card{max-width:400px}}@media(max-width:520px){.login-main{padding:24px}.login-card-mark{margin-bottom:24px}.login-card h2{font-size:25px}}
/* KOXXH login, compact shell and bot detail drawer */
.login-screen{display:flex!important;align-items:center;justify-content:center;grid-template-columns:1fr!important;padding:24px;background:#09090b}.login-aside{display:none!important}.login-main{width:min(440px,100%);min-height:0!important;padding:0!important;display:block!important}.login-card{width:100%;max-width:440px;padding:34px 32px!important;background:#141417;border:1px solid #333339;border-radius:10px;box-shadow:0 24px 80px #0008}.login-brand-line{display:grid;justify-items:center;gap:9px;text-align:center;margin:0 auto 8px}.login-logo{display:block;width:112px;height:112px;object-fit:contain;border-radius:50%;border:1px solid #37373d;box-shadow:0 8px 26px #0007}.login-powered{font-size:20px;font-weight:760;letter-spacing:-.04em;color:#fafafa}.login-minor{font-size:11px;color:#a1a1aa;letter-spacing:.04em}.login-disclaimer{max-width:340px;margin:12px auto 26px;text-align:center;color:#a1a1aa;font-size:12px;line-height:1.6}.login-card form{display:grid;gap:10px}.login-card form>input{width:100%;padding:13px 12px}.login-submit{margin:0!important;padding:13px 15px}.login-error{min-height:18px;margin:7px 0 0;text-align:center}.login-copyright,.login-security,.login-fallback,.login-kicker,.login-description,.login-label,.login-card-mark{display:none!important}.top{min-height:42px}.top-actions{display:none!important}.side{overflow-y:auto}.side .nav:not(.bot-session-list){min-height:0;overflow:auto}.side-lock{margin-top:8px;width:100%;font-size:10px;background:transparent;color:#a1a1aa;border-color:#39393f}.side-lock:hover{color:#fafafa}.bot-session-row{min-width:0;max-width:100%;overflow:hidden}.bot-session-select{min-width:0;max-width:100%;overflow:hidden}.bot-session-select .bot-label{display:block;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bot-session-select .bot-dot{flex:0 0 7px}#botDialog.modal{display:flex;align-items:stretch;justify-content:flex-end;padding:0;background:#000a}#botDialog .bot-drawer{width:min(520px,96vw);height:100dvh;max-height:100dvh;margin:0 0 0 auto;padding:20px;border-radius:12px 0 0 12px;border-right:0;animation:drawerIn .18s ease-out;box-shadow:-20px 0 70px #0008}@keyframes drawerIn{from{transform:translateX(24px);opacity:.7}to{transform:translateX(0);opacity:1}}.bot-drawer-nav{padding:10px 0 14px;border-bottom:1px solid #303036;margin-bottom:14px}.bot-drawer-nav-buttons{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.bot-drawer-nav-buttons button{font-size:10px;padding:6px 8px}.bot-drawer-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;margin-bottom:14px}.bot-drawer-head h2{margin:0 0 5px;font-size:18px}.bot-drawer-summary{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin-bottom:14px}.bot-summary-item{padding:10px;border:1px solid #303036;background:#1a1a1f;border-radius:6px;min-width:0}.bot-summary-label{font-size:9px;color:#a1a1aa;text-transform:uppercase;letter-spacing:.09em}.bot-summary-value{margin-top:4px;font-size:12px;font-weight:650;overflow-wrap:anywhere}.bot-primary-notice{padding:12px;border:1px solid #45454c;background:#1c1c21;color:#d4d4d8;border-radius:7px;font-size:11px;line-height:1.55}.bot-primary-notice .actions{margin-top:12px}.bot-drawer #botForm{max-height:calc(100dvh - 260px);overflow:auto;padding-right:3px}.bot-drawer #botForm.hidden{display:none!important}.settings-workspace{max-width:980px}.settings-group-title{margin:0 0 9px;font-size:12px;font-weight:700;color:#e4e4e7}.settings-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.settings-field{display:grid;gap:5px;min-width:0;font-size:11px;color:#d4d4d8}.settings-field textarea{width:100%;min-height:86px;padding:9px;font:11px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}.settings-checks{display:flex;gap:12px;flex-wrap:wrap}.settings-checks label{display:flex;align-items:center;gap:7px;font-size:11px;color:#d4d4d8}.settings-checks input{width:auto}.packet-compact-note{font-size:10px;color:#a1a1aa;border-top:1px solid #303036;padding-top:9px}.packet-help{font-size:10px;color:#a1a1aa}.packet-help summary{cursor:pointer}.packet-help code{display:inline-block;margin-top:6px;padding:5px;background:#0b0b0d;border:1px solid #333;border-radius:4px}.packet-flow{min-height:185px;display:grid;align-content:start;gap:0;padding:10px;border:1px solid #303036;background:#101014;border-radius:7px}.packet-flow-head{display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:8px}.packet-flow-title{font-size:12px;font-weight:700}.packet-flow-state{font-size:10px;color:#a1a1aa}.packet-flow-step{position:relative;display:grid;grid-template-columns:17px minmax(0,1fr);gap:8px;min-height:37px;color:#a1a1aa;font-size:10px}.packet-flow-step:not(:last-child):before{content:"";position:absolute;left:6px;top:13px;bottom:-2px;width:1px;background:#3f3f46}.packet-flow-icon{z-index:1;width:13px;height:13px;border-radius:50%;border:1px solid #52525b;background:#18181b}.packet-flow-step.done .packet-flow-icon{background:#d4d4d8;border-color:#d4d4d8;box-shadow:0 0 0 3px #d4d4d811}.packet-flow-step.failed .packet-flow-icon{background:#f87171;border-color:#f87171}.packet-flow-step.active .packet-flow-icon{border-color:#fafafa;box-shadow:0 0 0 3px #fafafa22;animation:flowPulse 1s ease-in-out infinite alternate}@keyframes flowPulse{to{box-shadow:0 0 0 6px #fafafa08}}.packet-flow-label{font-size:10px;color:#e4e4e7}.packet-flow-detail{font-size:9px;color:#71717a;margin-top:2px;overflow-wrap:anywhere}.packet-flow-empty{display:grid;place-items:center;min-height:150px;color:#71717a;font-size:11px}.packet-ack-note{margin-top:8px}.packet-state-pill{display:inline-flex;align-items:center;gap:6px;border:1px solid #3f3f46;border-radius:99px;background:#27272a;color:#d4d4d8;padding:4px 9px;font-size:9px;font-weight:800;letter-spacing:.08em;white-space:nowrap}.packet-state-pill.running{border-color:#31543d;background:#14291c;color:#86efac}.packet-state-pill.paused,.packet-state-pill.pending{border-color:#66501f;background:#30250f;color:#fbbf24}.packet-state-pill.failed{border-color:#6b3039;background:#33171d;color:#fda4af}.packet-state-pill.stopped{border-color:#465064;background:#1e293b;color:#cbd5e1}.packet-state-pill.idle{color:#a1a1aa}.packet-activity-card{margin-top:12px}.packet-log-toolbar{display:flex;align-items:center;gap:7px;margin-bottom:8px}.packet-log-toolbar select{max-width:145px;font-size:10px;padding:6px 7px}.packet-log-toolbar input{flex:1;min-width:120px;font-size:10px;padding:6px 8px}.packet-log-toolbar button{font-size:10px;padding:6px 9px;white-space:nowrap}.packet-log-content{display:grid;gap:8px;max-height:360px;overflow:auto;padding:2px;scrollbar-width:thin;scrollbar-color:#374354 transparent}.packet-log-flow{min-width:0;border:1px solid #303036;background:#101014;border-radius:7px;padding:8px}.packet-log-flow-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px}.packet-log-flow-title{min-width:0;overflow-wrap:anywhere;font-size:10px;font-weight:700;color:#e4e4e7}.packet-log-flow-state{flex:0 0 auto;font-size:9px;color:#a1a1aa;padding:2px 6px;border-radius:5px;background:#27272a}.packet-log-flow.failed .packet-log-flow-state{background:#3a2028;color:#fda4af}.packet-log-event{display:grid;grid-template-columns:66px 72px minmax(0,1fr);gap:7px;min-width:0;padding:5px 2px;border-top:1px solid #27272a;font-size:10px}.packet-log-time{color:#71717a;font:9px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}.packet-log-level{color:#a1a1aa;font-size:9px;text-transform:uppercase}.packet-log-event.failed .packet-log-level{color:#fda4af}.packet-log-event.active .packet-log-level{color:#fbbf24}.packet-log-detail{min-width:0;overflow-wrap:anywhere;color:#c4c4ca;line-height:1.45}.packet-log-empty{padding:18px;text-align:center;color:#71717a;font-size:10px}@media(max-width:520px){.packet-log-toolbar{flex-wrap:wrap}.packet-log-toolbar select{max-width:none;flex:1}.packet-log-toolbar input{flex:1 1 100%;order:3}.packet-log-event{grid-template-columns:54px 60px minmax(0,1fr);gap:5px}}.is-loading{pointer-events:none;opacity:.8}.is-loading:before{content:"";display:inline-block;width:11px;height:11px;margin-right:8px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;vertical-align:-2px;animation:spin .7s linear infinite}@media(max-width:720px){.settings-grid{grid-template-columns:1fr}.bot-drawer .modal-form{grid-template-columns:1fr}.bot-drawer #botForm{max-height:calc(100dvh - 300px)}#botDialog .bot-drawer{width:100vw;border-radius:0;padding:15px}.login-card{padding:26px 22px!important}.login-logo{width:100px;height:100px}}.login-screen.hidden{display:none!important}
body.visitor-mode button:disabled:not([data-view]):not([data-jump]):not(.bot-session-select):not(#logout):not(#toolBack)::after{content:'⊘';display:inline-block;margin-left:7px;color:#a1a1aa;font-size:13px;font-weight:700;vertical-align:middle}
body.visitor-mode input:disabled:not([type=checkbox]):not([type=radio]),body.visitor-mode select:disabled,body.visitor-mode textarea:disabled{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Ccircle cx='12' cy='12' r='9' fill='none' stroke='%23a1a1aa' stroke-width='2'/%3E%3Cpath d='M6 18 18 6' stroke='%23a1a1aa' stroke-width='2'/%3E%3C/svg%3E")!important;background-repeat:no-repeat!important;background-position:right 8px center!important;background-size:13px 13px!important;padding-right:29px!important}
body.visitor-mode input[type=checkbox]:disabled,body.visitor-mode input[type=radio]:disabled{appearance:none!important;-webkit-appearance:none!important;width:15px;height:15px;border:1px solid #a1a1aa;border-radius:50%;background:#27272a!important;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M5 19 19 5' stroke='%23a1a1aa' stroke-width='2'/%3E%3C/svg%3E")!important;background-position:center!important;background-size:100% 100%!important;background-repeat:no-repeat!important;opacity:.7}

.proxy-pool-layout{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(280px,.95fr);gap:10px}.proxy-pool-card{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:13px}.proxy-pool-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.proxy-pool-grid label{display:grid;gap:5px;font-size:10px;color:#aebbd0;min-width:0}.proxy-pool-grid input,.proxy-pool-grid textarea{width:100%;min-width:0}.proxy-source-list{min-height:110px;resize:vertical;font:10px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}.proxy-pool-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-top:12px}.proxy-pool-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}.proxy-pool-kpi{padding:10px;border:1px solid #293443;border-radius:8px;background:#0d141d;min-width:0}.proxy-pool-kpi strong{display:block;font-size:19px;margin-top:4px}.proxy-queue-list{display:grid;gap:5px;max-height:180px;overflow:auto}.proxy-queue-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 8px;border:1px solid #283545;border-radius:7px;background:#0d141d;font-size:10px}.proxy-queue-item span:first-child{min-width:0;overflow-wrap:anywhere}.proxy-state{display:inline-flex;align-items:center;gap:5px;font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.04em}.proxy-state.healthy{color:var(--green)}.proxy-state.failed,.proxy-state.quarantined{color:#fda4af}.proxy-state.testing,.proxy-state.degraded{color:var(--amber)}.proxy-table-wrap{overflow:auto;max-height:360px}.proxy-table{width:100%;border-collapse:collapse;font-size:10px;min-width:760px}.proxy-table th,.proxy-table td{padding:8px;border-bottom:1px solid #25303d;text-align:left;white-space:nowrap}.proxy-table th{color:#8190a4;font-weight:650;position:sticky;top:0;background:#111923}.proxy-groups{display:grid;gap:6px}.proxy-group{padding:8px;border:1px solid #283545;border-radius:7px;background:#0d141d;font-size:10px;line-height:1.55}.proxy-error{color:#fda4af;font-size:10px;white-space:pre-wrap;overflow-wrap:anywhere}@media(max-width:850px){.proxy-pool-layout{grid-template-columns:1fr}}@media(max-width:600px){.proxy-pool-grid{grid-template-columns:1fr}.proxy-pool-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}

/* Compact Bot Fleet workspace and consistent page chrome */
.side .brand{min-height:44px;padding:5px 8px 10px;gap:8px;font-size:15px;font-weight:760;letter-spacing:-.03em}
.side .brand .mark{width:34px;height:34px;flex:0 0 34px;border:0;border-radius:9px;background:transparent;display:grid;place-items:center;overflow:hidden;box-shadow:none}
.side .brand .mark img{display:block;width:34px;height:34px;object-fit:contain}
.side .brand-name{line-height:1}
.side .brand-sub{display:none!important}
.side .nav{gap:4px}
.side-lock{margin-top:22px!important;padding-top:10px!important;border-top:1px solid #303036!important;border-radius:0!important}
.page-actions{display:flex;align-items:center;gap:9px;margin-left:auto}
.page-actions .small{font-size:9px;letter-spacing:.08em}
.bots-page-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}
.bots-page-title{display:flex;align-items:center;gap:9px}
.bots-page-card{padding:12px}
.bot-workspace-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px}
.bot-workspace-item{display:flex;align-items:center;gap:9px;min-width:0;padding:11px;border:1px solid #303036;border-radius:8px;background:#141417}
.bot-workspace-item.active{border-color:#71717a;background:#1a1a1f}
.bot-workspace-select{display:flex;align-items:center;gap:9px;flex:1;min-width:0;padding:0;border:0;background:transparent;text-align:left}
.bot-workspace-meta{display:grid;gap:4px;min-width:0}
.bot-workspace-name{font-size:12px;font-weight:700;color:#f4f4f5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bot-workspace-server{font-size:10px;color:#a1a1aa;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bot-workspace-state{font-size:9px;color:#a1a1aa}
.bot-workspace-item .bot-dot{width:8px;height:8px;border-radius:50%;flex:0 0 8px}
.storage-health-card{display:grid;gap:10px;margin-bottom:10px}
.storage-health-head,.backup-options-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.storage-health-head strong{font-size:12px}
.storage-health-state{font-size:9px;padding:4px 7px;border-radius:99px;background:#27272a;color:#d4d4d8}
.storage-health-state.ok{background:#14291c;color:#86efac}
.storage-health-state.warn{background:#30250f;color:#fbbf24}
.storage-health-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}
.storage-health-grid>div{display:grid;gap:4px;min-width:0;padding:8px;border:1px solid #303036;border-radius:7px;background:#101014}
.storage-health-grid strong{font-size:11px;overflow-wrap:anywhere}
.storage-restore-errors{padding:8px;border:1px solid #713f3f;border-radius:7px;background:#271517;color:#fca5a5;font-size:10px;white-space:pre-wrap}
.backup-options-card{margin-bottom:10px}
.backup-options-head{margin-bottom:10px}
.backup-scope-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:9px}
.backup-scope-grid label{display:flex;align-items:center;gap:7px;min-width:0;padding:8px;border:1px solid #303036;border-radius:7px;background:#101014;font-size:10px;color:#d4d4d8}
.backup-scope-grid input{width:auto;flex:0 0 auto}
@media(max-width:680px){.storage-health-grid{grid-template-columns:1fr}.backup-scope-grid{grid-template-columns:1fr}.bot-workspace-list{grid-template-columns:1fr}}

/* Bot drawer redesign */
#botDialog{place-items:stretch end;padding:0;background:rgba(2,6,12,.76);backdrop-filter:none}
#botDialog .bot-drawer{width:min(720px,96vw);height:100dvh;max-height:100dvh;padding:26px 28px 20px;border:1px solid #344254;border-right:0;border-radius:20px 0 0 20px;background:#0e141d;box-shadow:-28px 0 90px #0009;display:flex;flex-direction:column;gap:0;animation:drawerIn .22s cubic-bezier(.2,.8,.2,1)}
.bot-drawer-head{flex:0 0 auto;align-items:flex-start;margin-bottom:18px}.bot-drawer-kicker{font-size:9px;font-weight:800;letter-spacing:.18em;color:#a3e635;margin-bottom:6px}.bot-drawer-head h2{font-size:21px;letter-spacing:-.04em;margin:0 0 4px}.bot-drawer-head .small{font-size:11px}.bot-drawer-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0;margin:0 0 20px;padding:17px 18px 15px;border:1px solid #344252;border-radius:15px;background:#111923;box-shadow:0 12px 35px #0002;position:relative;overflow:hidden}.bot-drawer-summary:before{content:"";position:absolute;inset:0 auto 0 0;width:3px;background:var(--bot-status-color,var(--amber))}.bot-drawer-summary .bot-summary-status{grid-column:1/-1;display:flex;align-items:center;gap:7px;margin-bottom:14px;color:var(--bot-status-color,var(--amber));font-size:10px;font-weight:800;letter-spacing:.11em;text-transform:uppercase}.bot-summary-status:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;box-shadow:0 0 12px currentColor}.bot-summary-item{padding:10px 12px;border:0;border-radius:0;background:transparent;min-width:0;border-left:1px solid #2b3948}.bot-summary-item:nth-child(3n+2){border-left:0}.bot-summary-item:nth-child(n+3){border-top:1px solid #283545}.bot-summary-label{font-size:9px;color:#8292a6;letter-spacing:.12em}.bot-summary-value{margin-top:5px;font-size:13px;font-weight:680;color:#edf3fa}.bot-drawer-nav{flex:0 0 auto;padding:0 0 17px;border-bottom:1px solid #2b3948;margin-bottom:16px}.bot-drawer-nav-buttons{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:10px}.bot-drawer-nav-buttons button{display:flex;align-items:center;justify-content:center;gap:7px;min-height:42px;padding:8px 10px;border:1px solid #2e3c4d;border-radius:10px;background:#141e2a;color:#b9c7d8;font-size:11px;font-weight:650;transition:transform .16s,border-color .16s,background .16s,color .16s,box-shadow .16s}.bot-drawer-nav-buttons button span{font-size:14px;color:#91a5bd}.bot-drawer-nav-buttons button:hover{transform:translateY(-1px);border-color:#71859d;background:#223246;color:#fff;box-shadow:0 6px 16px #0003}.bot-drawer-nav-buttons button.active{border-color:#a3e63588;background:#1a2b27;color:#d9f99d;box-shadow:inset 0 0 0 1px #a3e63522}.bot-drawer-nav-buttons button.active span{color:#bef264}.bot-drawer-actions{display:flex;justify-content:flex-end;align-items:center;gap:9px;margin-top:auto;padding-top:16px;border-top:1px solid #2b3948}.bot-drawer-actions button,.bot-form-actions button{min-width:104px;min-height:40px;border-radius:10px;font-weight:720}.bot-drawer-actions .secondary{background:#1b2837;border-color:#35475c;color:#cbd5e1}.bot-drawer-actions .secondary:hover{background:#26384d;border-color:#647b97}.bot-drawer #botForm{display:flex;flex:1;min-height:0;max-height:none;overflow:hidden;flex-direction:column;padding:0}.bot-drawer #botForm.hidden{display:none!important}.bot-form-scroll{flex:1;min-height:0;overflow:auto;padding:0 4px 8px 0;scrollbar-width:thin;scrollbar-color:#3a4b60 transparent}.bot-form-section{padding:16px 17px;margin-bottom:12px;border:1px solid #2d3b4b;border-radius:14px;background:#111923}.bot-form-section-head{display:flex;align-items:center;gap:11px;margin-bottom:14px}.bot-form-step{width:31px;height:31px;display:grid;place-items:center;border:1px solid #a3e63555;border-radius:9px;background:#a3e63512;color:#bef264;font-size:10px;font-weight:850}.bot-form-section-head h3{margin:0;color:#e8eef6;font-size:13px}.bot-form-section-head p{margin:2px 0 0;color:#8190a4;font-size:10px}.bot-drawer .modal-form{gap:12px}.bot-drawer .modal-form label,.bot-agent-grid label{gap:6px;color:#aebdd0;font-size:10px;font-weight:620}.bot-drawer .modal-form input,.bot-drawer .modal-form select,.bot-agent-grid input,.bot-agent-grid select{min-height:40px;border-radius:9px;background:#0c141e;border-color:#334356;padding:9px 11px;font-size:12px;transition:border-color .15s,box-shadow .15s,background .15s}.bot-drawer .modal-form input:focus,.bot-agent-grid input:focus,.bot-agent-grid select:focus{border-color:#a3e63599;box-shadow:0 0 0 3px #a3e63513;background:#101b27}.bot-agent-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.bot-agent-grid label{display:grid;min-width:0}.bot-toggle-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin-top:13px}.bot-toggle{position:relative;display:flex;align-items:center;gap:10px;min-width:0;padding:12px;border:1px solid #304052;border-radius:11px;background:#0e1721;cursor:pointer;transition:border-color .16s,background .16s}.bot-toggle:hover{border-color:#71859d;background:#152230}.bot-toggle input{position:absolute;opacity:0;pointer-events:none}.bot-toggle-mark{width:17px;height:17px;flex:0 0 17px;border:1px solid #52647a;border-radius:5px;background:#111b26;position:relative}.bot-toggle input:checked+.bot-toggle-mark{border-color:#a3e635;background:#a3e635}.bot-toggle input:checked+.bot-toggle-mark:after{content:"";position:absolute;left:4px;top:1px;width:5px;height:9px;border:solid #14200c;border-width:0 2px 2px 0;transform:rotate(45deg)}.bot-toggle strong,.bot-toggle small{display:block}.bot-toggle strong{font-size:10px;color:#e5edf6}.bot-toggle small{margin-top:3px;color:#8291a4;font-size:9px;line-height:1.4}.bot-advanced{margin-top:12px;padding:11px 12px;border:1px solid #2c3a4a;border-radius:10px;background:#0d151f}.bot-advanced summary{display:flex;align-items:center;gap:9px;cursor:pointer;color:#dce6f2;font-size:11px;font-weight:700;list-style:none}.bot-advanced summary::-webkit-details-marker{display:none}.bot-advanced summary:before{content:"＋";color:#a3e635;font-size:15px}.bot-advanced[open] summary:before{content:"−"}.bot-advanced summary span{margin-left:auto;color:#77879b;font-size:9px;font-weight:500}.bot-advanced textarea{width:100%;min-height:76px;margin-top:11px;resize:vertical;border:1px solid #344457;border-radius:8px;background:#09111a;color:#cbd5e1;padding:10px;font:10px/1.5 ui-monospace,monospace}.bot-form-actions{flex:0 0 auto;justify-content:flex-end;align-items:center;margin-top:12px;padding-top:14px;border-top:1px solid #2b3948}.bot-form-actions #botFormStatus{margin-right:auto}.bot-primary-notice{margin:0;padding:15px;border:1px solid #35475b;border-radius:12px;background:#14202c;color:#c8d5e5}.bot-drawer.is-creating .bot-drawer-summary,.bot-drawer.is-creating .bot-drawer-nav,.bot-drawer.is-creating #botDrawerActions{display:none}.bot-drawer.is-creating .bot-drawer-head{margin-bottom:20px}.bot-drawer.is-creating #botForm{display:flex!important}.bot-drawer.is-editing #botDrawerActions{display:none}.bot-drawer.is-editing #botForm{display:flex!important}.bot-drawer.is-editing .bot-drawer-summary,.bot-drawer.is-editing .bot-drawer-nav{display:none}.bot-status-connected{--bot-status-color:#86efac}.bot-status-connecting{--bot-status-color:#fbbf24}.bot-status-offline{--bot-status-color:#fb7185}
@media(max-width:680px){#botDialog .bot-drawer{width:100vw;padding:19px 16px 14px;border-radius:0}.bot-drawer-summary{grid-template-columns:repeat(2,minmax(0,1fr));padding:14px}.bot-drawer-nav-buttons{grid-template-columns:repeat(2,minmax(0,1fr))}.bot-toggle-grid{grid-template-columns:1fr}}

/* Flat dark surfaces: avoid expensive backdrop filters and mismatched gradients. */
.section-lock-overlay{background:rgba(4,7,12,.76)!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
.section-lock-card{background:#121821!important;background-image:none!important;border-color:#354252!important;box-shadow:none!important;border-radius:10px!important}
.section-lock-icon{background:#1b2530!important;border-color:#465466!important;color:#aab8ca!important}
.section-lock-card .eyebrow{color:#aab8ca!important}
.section-lock-message{color:#d5dde7!important}
#botDialog{background:rgba(2,6,12,.76)!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
#botDialog .bot-drawer{background:#101720!important;background-image:none!important;box-shadow:none!important;animation:none!important;border-color:#303b49!important;border-radius:12px 0 0 12px!important}
.bot-drawer-summary,.bot-drawer-nav-buttons button,.bot-drawer-nav-buttons button.active,.bot-form-section,.overview-proxy-card{background:#121a24!important;background-image:none!important;box-shadow:none!important}
.bot-drawer-nav-buttons button.active{border-color:#a3e63588!important;color:#d9f99d!important}
.bot-drawer-nav-buttons button:hover{transform:none!important;box-shadow:none!important}
.login-aside{background:#101013!important;background-image:none!important}
.login-screen{background:#09090b!important;background-image:none!important}
.mark{flex:0 0 32px!important;width:32px!important;height:32px!important;overflow:hidden!important;border:1px solid #29313b!important;border-radius:8px!important;background:#050607!important}
.mark img{display:block;width:32px!important;height:32px!important;object-fit:contain!important;background:#050607!important;mix-blend-mode:normal}
@media(prefers-reduced-motion:reduce){.bot-drawer{animation:none!important}*{scroll-behavior:auto!important;transition:none!important}}
/* Bot workspace: match the compact charcoal dashboard instead of a separate blue-toned app. */
#botDialog{background:rgba(0,0,0,.72)!important}
#botDialog .bot-drawer{
 width:min(660px,94vw)!important;padding:20px 22px 16px!important;
 background:#0b0e13!important;border:1px solid #25303d!important;border-radius:8px 0 0 8px!important;
 box-shadow:none!important;animation:none!important;
}
.bot-drawer-head{margin-bottom:14px!important}
.bot-drawer-head h2{font-size:19px!important;letter-spacing:-.025em!important}
.bot-drawer-kicker{color:var(--accent)!important;letter-spacing:.14em!important}
.bot-drawer-summary{margin-bottom:14px!important;padding:12px!important;border:1px solid var(--line)!important;border-radius:7px!important;background:var(--panel2)!important;box-shadow:none!important}
.bot-drawer-summary:before{display:none!important}
.bot-drawer-summary .bot-summary-status{margin-bottom:8px!important;letter-spacing:.08em!important}
.bot-summary-item{padding:8px 10px!important;border-color:var(--line)!important}
.bot-summary-label{color:var(--muted)!important;letter-spacing:.08em!important}
.bot-summary-value{font-size:12px!important;color:var(--text)!important}
.bot-drawer-nav{padding-bottom:12px!important;margin-bottom:12px!important;border-color:var(--line)!important}
.bot-drawer-nav-buttons{gap:6px!important}
.bot-drawer-nav-buttons button{
 min-height:34px!important;padding:6px 9px!important;border:1px solid var(--line)!important;
 border-radius:6px!important;background:#0e141d!important;color:#aab4c2!important;
 box-shadow:none!important;transition:border-color .12s,background .12s,color .12s!important;
}
.bot-drawer-nav-buttons button:hover{transform:none!important;background:#171e28!important;border-color:#465466!important;color:var(--text)!important;box-shadow:none!important}
.bot-drawer-nav-buttons button.active{background:#1b242c!important;border-color:#657344!important;color:#d4e6a3!important;box-shadow:inset 2px 0 0 var(--accent)!important}
.bot-drawer #botForm{gap:0!important}
.bot-form-scroll{padding:0 2px 8px 0!important;scrollbar-color:#303b49 transparent!important}
.bot-form-section{
 padding:13px 14px!important;margin-bottom:9px!important;
 border:1px solid var(--line)!important;border-radius:7px!important;background:var(--panel)!important;box-shadow:none!important;
}
.bot-form-section-head{gap:9px!important;margin-bottom:11px!important}
.bot-form-step{width:26px!important;height:26px!important;border-radius:6px!important;border-color:#46543a!important;background:#192017!important;color:#c5df8b!important}
.bot-form-section-head h3{font-size:12px!important;color:var(--text)!important}
.bot-form-section-head p{font-size:10px!important;color:var(--muted)!important}
.bot-form-hint{margin:0 0 10px!important;color:var(--muted)!important;font-size:10px!important}
.bot-drawer .modal-form{gap:9px!important}
.bot-drawer .modal-form label,.bot-agent-grid label{gap:5px!important;color:#a7b0bd!important;font-size:10px!important}
.bot-drawer .modal-form input,.bot-drawer .modal-form select,.bot-agent-grid input,.bot-agent-grid select{
 min-height:36px!important;border-radius:5px!important;background:#080b10!important;border:1px solid #303946!important;
 padding:8px 9px!important;color:var(--text)!important;font-size:11px!important;box-shadow:none!important;
}
.bot-drawer .modal-form input:focus,.bot-drawer .modal-form select:focus,.bot-agent-grid input:focus,.bot-agent-grid select:focus{
 border-color:#84945d!important;box-shadow:0 0 0 2px #a3e63512!important;background:#0b1016!important;
}
.bot-agent-grid{gap:9px!important}
.bot-toggle-grid{gap:7px!important;margin-top:10px!important}
.bot-toggle{padding:9px 10px!important;border:1px solid var(--line)!important;border-radius:6px!important;background:#0e141d!important;transition:border-color .12s,background .12s!important}
.bot-toggle:hover{border-color:#465466!important;background:#141b25!important}
.bot-toggle-mark{border-radius:4px!important;border-color:#465466!important;background:#080b10!important}
.bot-toggle strong{font-size:10px!important;color:var(--text)!important}
.bot-toggle small{font-size:9px!important;color:var(--muted)!important}
.bot-advanced{margin-top:9px!important;padding:9px 10px!important;border:1px solid var(--line)!important;border-radius:6px!important;background:#0e141d!important}
.bot-advanced summary{font-size:10px!important;color:#c8d0dc!important}
.bot-advanced summary:before{color:var(--accent)!important}
.bot-advanced textarea{border-radius:5px!important;background:#080b10!important;border-color:#303946!important}
.bot-form-actions,.bot-drawer-actions{padding-top:11px!important;margin-top:10px!important;border-color:var(--line)!important}
.bot-form-actions button,.bot-drawer-actions button{min-height:34px!important;min-width:92px!important;border-radius:6px!important;font-size:11px!important}
#botDialog button.primary,#botDialog .primary{background:var(--accent)!important;border-color:var(--accent)!important;color:#141b0d!important}
#botDialog button.primary:hover,#botDialog .primary:hover{background:#b4ed57!important;border-color:#b4ed57!important;color:#141b0d!important}
#botDialog button.primary:disabled{background:#293126!important;border-color:#35402b!important;color:#85936f!important;opacity:1!important}
#botDialog button.secondary{background:#141a23!important;border-color:var(--line)!important;color:#c3ccd8!important}
#botDialog button.secondary:hover{background:#1a222d!important;border-color:#465466!important}
.bot-form-actions #botFormStatus{max-width:65%;line-height:1.45}
.bot-form-actions #botFormStatus.danger{color:#fda4af!important}
#botForm [aria-invalid="true"]{border-color:#fb7185!important;box-shadow:0 0 0 2px #fb71851c!important}
.bot-drawer.is-creating .bot-drawer-head{margin-bottom:13px!important}
.bot-primary-notice{border-radius:7px!important;background:var(--panel2)!important;border-color:var(--line)!important;color:#cbd5e1!important}
@media(max-width:680px){
 #botDialog .bot-drawer{width:100vw!important;padding:15px 13px 12px!important;border-radius:0!important}
 .bot-form-section{padding:11px!important}
 .bot-form-actions #botFormStatus{max-width:100%}
}
/* Bot management v2 — compact operational console, aligned with the main charcoal UI. */
#botDialog .bot-drawer{width:min(700px,96vw)!important;background:#090c11!important;border-color:#262b33!important;border-radius:7px 0 0 7px!important;padding:21px 22px 17px!important}
.bot-drawer-head{padding-bottom:14px!important;border-bottom:1px solid #222831!important;margin-bottom:15px!important}
.bot-drawer-heading{min-width:0}
.bot-drawer-kicker{font-size:9px!important;color:#b8d66b!important;letter-spacing:.18em!important}
.bot-drawer-head h2{font-size:21px!important;font-weight:760!important;letter-spacing:-.035em!important}
.bot-drawer-head p{font-size:11px!important;color:#8993a1!important}
.bot-drawer-summary{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:0!important;padding:0!important;margin:0 0 20px!important;background:#10141a!important;border:1px solid #272e38!important;border-radius:6px!important;overflow:hidden}
.bot-drawer-summary .bot-summary-status{grid-column:1/-1!important;display:flex!important;align-items:center!important;gap:8px!important;margin:0!important;padding:11px 13px!important;border-bottom:1px solid #272e38!important;font-size:10px!important;font-weight:800!important;letter-spacing:.12em!important;color:var(--bot-status-color)!important}
.bot-drawer-summary .bot-summary-status:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;box-shadow:0 0 9px color-mix(in srgb,currentColor 35%,transparent)}
.bot-summary-item{padding:11px 13px!important;border:0!important;border-radius:0!important;background:transparent!important;min-height:58px!important}
.bot-summary-item:nth-of-type(3n+1){border-right:1px solid #272e38!important}
.bot-summary-item:nth-of-type(n+5){border-top:1px solid #272e38!important}
.bot-summary-label{font-size:8px!important;letter-spacing:.12em!important;color:#737e8d!important}
.bot-summary-value{font-size:11px!important;font-weight:680!important;color:#e0e5ec!important}
.bot-drawer-nav{padding:0 0 17px!important;margin:0 0 14px!important;border:0!important}
.bot-section-heading{display:flex;align-items:center;justify-content:space-between;margin-bottom:9px}
.bot-section-heading>span{font-size:9px;font-weight:800;letter-spacing:.16em;color:#8993a1}
.bot-section-heading small{font-size:9px;color:#687382}
.bot-drawer-nav-buttons{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:7px!important;margin:0!important}
.bot-drawer-nav-buttons button{
 display:grid!important;grid-template-columns:30px minmax(0,1fr) 12px!important;align-items:center!important;gap:10px!important;
 min-height:59px!important;padding:9px 11px!important;text-align:left!important;
 border:1px solid #252c36!important;border-radius:5px!important;background:#0d1117!important;
 color:#d5dbe4!important;box-shadow:none!important;transition:background .12s,border-color .12s!important;
}
.bot-drawer-nav-buttons button>svg{width:17px;height:17px;padding:6px;box-sizing:content-box;border:1px solid #303946;border-radius:4px;color:#a6b0bd;fill:none;stroke:currentColor;stroke-width:1.55;stroke-linecap:round;stroke-linejoin:round;background:#131922}
.bot-drawer-nav-buttons button .bot-nav-copy{display:grid;gap:3px;min-width:0}
.bot-drawer-nav-buttons button .bot-nav-copy strong{font-size:10px;font-weight:750;color:#dce2e9}
.bot-drawer-nav-buttons button .bot-nav-copy small{font-size:9px;font-weight:450;color:#7f8997;white-space:normal}
.bot-drawer-nav-buttons button>b{font-size:11px;font-weight:500;color:#596575}
.bot-drawer-nav-buttons button:hover{transform:none!important;background:#141a22!important;border-color:#46515f!important;box-shadow:none!important}
.bot-drawer-nav-buttons button:hover>svg{border-color:#58654a;color:#c3df82}
.bot-drawer-nav-buttons button.active{background:#151c19!important;border-color:#657344!important;box-shadow:inset 2px 0 #b8d66b!important}
.bot-drawer-nav-buttons button.active>svg{color:#c3df82;border-color:#657344;background:#1a2417}
.bot-drawer-actions{display:flex!important;justify-content:flex-end!important;gap:8px!important;padding-top:13px!important;margin-top:0!important;border-top:1px solid #252c36!important}
.bot-drawer-actions button{display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:8px!important;min-height:35px!important;padding:0 13px!important;border-radius:5px!important;font-size:10px!important}
.bot-drawer-actions button svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
#botDrawerOkay{min-width:86px!important}
.bot-drawer-actions #botDrawerEdit{min-width:130px!important}
#botDialog .bot-drawer .icon{border-radius:5px!important}
#botDialog .bot-drawer .icon svg{width:14px;height:14px}
#botDialog .bot-drawer .icon{display:grid;place-items:center}
.bot-drawer.is-editing .bot-drawer-head{border-bottom:1px solid #222831!important}
.bot-drawer.is-editing .bot-form-section{border-radius:5px!important}
#botFormStatus{font-size:10px!important}
@media(max-width:680px){
 #botDialog .bot-drawer{width:100vw!important;padding:15px 13px 12px!important;border-radius:0!important}
 .bot-drawer-summary{grid-template-columns:repeat(2,minmax(0,1fr))!important}
 .bot-drawer-summary .bot-summary-status{grid-column:1/-1!important}
 .bot-drawer-nav-buttons{grid-template-columns:1fr!important}
 .bot-drawer-nav-buttons button{min-height:53px!important}
}
</style></head><body>
<div id="login" class="login-screen"><div class="login-main"><div class="login-card"><div class="login-brand-line"><img class="login-logo" src="/assets/koxxh-logo.webp" alt="KOXXH logo"><div class="login-powered">Powered By KOXXH</div><div class="login-minor">(temporary minor project)</div></div><p class="login-disclaimer">This is a small, temporary project and will be removed from the team&#39;s official repositories in the future.</p><form id="loginForm" autocomplete="on"><input id="credential" type="password" aria-label="Dashboard password" autocomplete="current-password" maxlength="256" placeholder="Password" required><button id="loginSubmit" class="primary login-submit" type="submit"><span>Unlock dashboard</span><span aria-hidden="true">→</span></button></form><p id="loginError" class="small danger login-error" role="alert" aria-live="polite"></p></div></div></div>
<div id="app" class="shell hidden"><aside class="side">
<div class="brand"><span class="mark"><img src="/assets/filbot-mascot.webp" alt="" width="34" height="34"></span><span class="brand-name">FILbot</span></div>
<div class="sub">Workspace</div><nav class="nav">
<button class="active" data-view="overview"><span class="ico"><svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M3.5 9.5h17M9.5 9.5v11M14.5 9.5v4M14.5 17h3"/></svg></span> Overview</button>
<button data-view="bots"><span class="ico"><svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.5" r="3.5"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/></svg></span> Bots</button>
<button data-view="logs"><span class="ico"><svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r=".8"/><circle cx="4.5" cy="12" r=".8"/><circle cx="4.5" cy="18" r=".8"/></svg></span> Logs</button>
<button data-view="packets"><span class="ico"><svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 8.5 4.5v9L12 21l-8.5-4.5v-9L12 3Z"/><path d="m3.8 7.7 8.2 4.4 8.2-4.4M12 12.1V21"/></svg></span> Packet Lab</button>
<button data-view="proxy-pool"><span class="ico"><svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.2 7.4 10.8 15M15.8 7.4 13.2 15M8.5 6h7"/></svg></span> Proxy Pool</button>
<button data-view="files"><span class="ico"><svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M8 12h8m-8 3h6"/></svg></span> Data &amp; files</button>
<button id="logout" type="button" class="side-lock"><span class="ico"><svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5m-4 4v2"/></svg></span> Lock dashboard</button>
</nav><div class="sidefoot">REMOTE OPERATOR PANEL<br>AUTHENTICATED SESSION</div></aside>
<main class="main"><div id="sectionLockOverlay" class="section-lock-overlay hidden" role="status" aria-live="polite"><div class="section-lock-card"><div class="section-lock-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></div><div class="eyebrow">Restricted section</div><div id="sectionLockMessage" class="section-lock-message"></div></div></div><div id="visitorBanner" class="visitor-banner hidden" role="status">READ-ONLY VISITOR MODE · controls are disabled</div><header class="top"><div class="top-left"><h1 id="pageTitle" class="page-title">Overview</h1><div id="pageSubtitle" class="page-subtitle">Live bot status and controls</div></div><div class="page-actions"><span class="small" id="liveIndicator">LIVE · AUTO REFRESH</span><button id="refresh" type="button" class="icon" title="Refresh current view" aria-label="Refresh current view">↻</button></div></header>
<section id="bots" class="view hidden">
 <div class="bots-page-head"><div class="bots-page-title"><span id="botsHeaderCount" class="count">0</span></div><button id="addBotButton" type="button" class="primary">＋ Add bot</button></div>
 <div class="card bots-page-card"><div class="section-head"><h3 class="section-title">Bot sessions</h3><span class="small">Select a bot to manage its connection and runtime controls.</span></div><div id="botWorkspaceList" class="bot-workspace-list"><!--BOT_WORKSPACE_ITEMS--></div></div>
</section>
<section id="console" class="view console-view hidden"><div class="console-grid"><section class="console-card"><div class="console-head"><div class="console-heading"><span>Server chat</span><span id="chatCount" class="count">0</span></div><div class="head-actions"><button type="button" class="copy-feed" id="copyChatFeed" title="Copy latest 700 chat messages" aria-label="Copy latest 700 chat messages">⧉</button><span class="small">Live messages</span></div></div><div id="consoleChat" class="feed" aria-live="polite"><div class="feed-empty">Waiting for chat…</div></div></section><section class="console-card"><div class="console-head"><div class="console-heading"><span>Events</span><span id="eventCount" class="count">0</span></div><div class="head-actions"><button class="filter active" data-event-filter="all">All</button><button class="filter" data-event-filter="warn">Warn</button><button class="filter" data-event-filter="error">Errors</button><button type="button" class="copy-feed" id="copyEventFeed" title="Copy latest 700 events" aria-label="Copy latest 700 events">⧉</button></div></div><div id="consoleLogs" class="feed" aria-live="polite"><div class="feed-empty">Waiting for events…</div></div></section></div><div class="command-dock"><form id="consoleForm" class="console-form"><input id="consoleCommand" type="text" autocomplete="off" maxlength="1024" placeholder="Command: help · agent status · force-lock status" required><button class="primary" type="submit">Run ↵</button></form><div class="command-hints"><span class="small">Quick:</span><button class="hint" data-command="help">help</button><button class="hint" data-command="agent status">agent status</button><button class="hint" data-command="force-lock status">force-lock status</button><button class="hint" id="toggleCommandDirectory" type="button">All commands ▾</button></div><div id="commandDirectory" class="command-directory hidden"></div></div></section>
<section id="logs" class="view hidden"><div class="section-head"><div></div><div class="logs-toolbar"><select id="logFileSelect" aria-label="Select log file"><option value="">Loading log files…</option></select><input id="logSearch" type="search" placeholder="Search in selected log…"><span id="logCount" class="count">0</span></div></div><div class="card log-card"><div class="log-card-head"><strong id="logActiveName">Select a log file</strong><span id="logMeta" class="small">Latest records</span></div><div id="logContent" class="log-content" aria-live="polite"><div class="log-empty">Loading structured logs…</div></div></div></section>
<section id="tools" class="view hidden">
  <div id="toolCatalogView">
   <div class="section-head"><div></div><div class="tool-toolbar"><button id="toolEnableAll" type="button">Enable all</button><button id="toolDisableAll" type="button">Disable all</button><input id="toolSearch" type="search" placeholder="Search tools…"><span id="toolCount" class="count">0</span></div></div>
   <div id="toolGrid" class="tool-grid"><div class="tool-empty">Loading tools…</div></div>
  </div>
  <div id="toolDetailView" class="hidden">
   <div class="tool-detail-head"><button id="toolBack" type="button">← All tools</button><span id="toolAccess" class="tool-badge">Tool</span></div>
   <div class="tool-layout">
    <div class="card tool-panel"><h3 id="toolPageTitle">Tool</h3><p id="toolDescription" class="tool-description"></p><form id="toolForm"><div id="toolFields" class="tool-fields"></div><div class="tool-actions"><button id="toolRun" class="primary" type="submit">Run tool</button><span id="toolHint" class="small">Read-only tool</span></div></form></div>
    <div class="card tool-panel"><div class="section-head"><h3>Execution result</h3><span id="toolResultState" class="small">Not run</span></div><pre id="toolResult" class="tool-result">Run the tool to see its result.</pre></div>
   </div>
  </div>
 </section>

 <section id="ai-context" class="view hidden">
  <div class="section-head">
   <div></div>
   <button id="aiContextRefresh" type="button">Refresh</button>
  </div>
  <div class="card" style="margin-bottom:10px;padding:13px">
   <div class="section-head"><h3 class="section-title">Player profiles</h3><span class="tool-badge read">Separate pipeline · always on</span></div>
   
  </div>
  <div id="aiContextGrid" class="tool-grid"><div class="tool-empty">Loading AI context settings…</div></div>
 </section>

 <section id="developer-tools" class="view hidden">
  <div id="developerToolCatalogView">
   <div class="section-head"><div></div><span id="developerToolCount" class="count">0</span></div>
   <div id="developerToolGrid" class="dev-tool-grid"><div class="tool-empty">Loading code tools…</div></div>
  </div>
  <div id="developerToolDetailView" class="hidden">
   <div class="dev-tool-detail-head"><button id="developerToolBack" type="button">← All code tools</button><span id="developerToolTag" class="dev-tool-tag">Utility</span></div>
   <div class="dev-tool-layout">
    <div class="dev-tool-panel">
     <h2 id="developerToolTitle" class="section-title">Code tool</h2>
     <p id="developerToolDescription" class="section-note"></p>
     <div id="developerToolWarning" class="dev-tool-warning hidden"></div>
     <div id="developerToolScope" class="dev-tool-scope"></div>
     <form id="developerToolForm">
      <div id="developerToolFields" class="dev-tool-fields"></div>
      <button id="developerToolRun" class="primary" type="submit">Run tool</button>
     </form>
     <div id="developerToolDisabled" class="dev-tool-warning hidden"></div>
    </div>
    <div class="dev-tool-panel">
     <div class="section-head"><h3>Execution result</h3><span id="developerToolResultState" class="small">Not run</span></div>
     <pre id="developerToolResult" class="dev-tool-result">Run the selected utility to see its output.</pre>
     <div class="dev-tool-actions"><button id="developerToolCopy" type="button">Copy result</button><button id="developerToolDownload" type="button">Download JSON</button></div>
    </div>
   </div>
  </div>
 </section>
 <section id="packets" class="view hidden packet-view"><div class="section-head"><div></div><span class="small" id="packetBotLabel">Selected bot</span></div><div class="packet-layout"><div class="packet-card"><form id="packetForm" class="packet-form"><label>Protocol stage<select id="packetStage"><option value="auto">Auto-detect current stage</option><option value="login">Login</option><option value="configuration">Configuration</option><option value="play">Play</option></select></label><label>Packet name<input id="packetName" list="packetCatalog" maxlength="64" required spellcheck="false" placeholder="e.g. custom_payload"><datalist id="packetCatalog"></datalist><span class="small" id="packetCatalogStatus">Loading packet catalog…</span></label><button type="button" id="packetBuildTemplate">Generate packet</button><div class="packet-file-tools"><input id="packetJsonFile" type="file" accept=".json,application/json,text/json" hidden><button type="button" id="packetUploadJson">Upload JSON</button><button type="button" id="packetClearJson">Clear loaded JSON</button><span id="packetJsonFileStatus" class="packet-file-status" aria-live="polite">No JSON file loaded</span></div><label>Packet body<textarea id="packetPayload" maxlength="5000" spellcheck="false" placeholder="Paste JSON here (maximum 5,000 editable characters), or upload a JSON file for larger bodies.">{}</textarea><span class="small" id="packetPayloadCounter">2 / 5,000 characters · larger bodies show a 5,000-character preview</span><details class="packet-help"><summary>Binary fields</summary><code>{"$bytesBase64":"AAECAw=="}</code> converts to a protocol Buffer.</details></label><details class="packet-generator" open><summary>Advanced packet generator</summary><div class="packet-generator-grid"><label>Generator mode<select id="packetGeneratorMode"><option value="schema">Protocol schema</option><option value="fixed">Fixed-size payload</option><option value="shell">Shell-like script</option></select></label><label>Payload field<input id="packetGeneratorField" maxlength="64" value="data" spellcheck="false"></label><label>Payload size<div class="packet-unit-field"><input id="packetGeneratorSize" type="number" min="0" max="20000000" step="1" value="1024"><select id="packetGeneratorSizeUnit" aria-label="Generator size unit"><option value="bytes">B</option><option value="kib">KiB</option><option value="mib">MiB</option></select></div></label><label>Pattern / input encoding<select id="packetGeneratorEncoding"><option value="utf8">UTF-8 text</option><option value="hex">Hex bytes</option><option value="base64">Base64 bytes</option></select></label><label>Fill pattern<input id="packetGeneratorFill" maxlength="128" value="A" spellcheck="false"></label></div><label>Safe Shell-like script<textarea id="packetShellScript" spellcheck="false">SIZE=4096&#10;FILL=A&#10;repeat "$SIZE" "$FILL"</textarea></label><div class="packet-generator-note">The script is interpreted by a restricted in-browser generator. Supported statements: variable assignments, repeat, printf, echo and emit. It does not launch an OS shell or allow pipes, redirection, subprocesses or command substitution. Generated output is capped at 20,000,000 bytes.</div><div id="packetGeneratorStatus" class="packet-file-status" aria-live="polite">Choose a mode and select Generate packet.</div></details><label>Stream lifecycle<select id="packetReconnectMode"><option value="stop">Stop when disconnected</option><option value="resume">Pause and resume after reconnect (trusted targets only)</option></select><span class="small">While disconnected, no packets are sent. The stream resumes on a fresh ready connection, keeping its original budgets; reconnect wait is capped at 120 seconds.</span></label><div class="packet-controls"><label>Bandwidth<div class="packet-unit-field"><input id="packetBytesPerSecond" type="number" min="128" max="20000000" step="1" value="1024"><select id="packetBytesPerSecondUnit" aria-label="Bandwidth unit"><option value="bytes">B</option><option value="mb">MB</option></select></div></label><label>Packets/sec<input id="packetPacketsPerSecond" type="number" min="1" max="1000" step="1" value="1"></label><label>Duration (ms)<input id="packetDurationMs" type="number" min="1000" max="30000" step="1000" value="5000"></label><label>Packet budget<input id="packetMaxTotalPackets" type="number" min="1" max="5000" step="1" value="10"></label><label>Byte budget<div class="packet-unit-field"><input id="packetMaxTotalBytes" type="number" min="1024" max="134217728" step="1024" value="65536"><select id="packetMaxTotalBytesUnit" aria-label="Byte budget unit"><option value="bytes">B</option><option value="mb">MB</option></select></div></label></div><div class="packet-actions"><button type="button" class="primary" id="packetSend">Send once</button><button type="button" id="packetStart">Start stream</button><button type="button" id="packetStop">Stop stream</button></div><div class="packet-compact-note">20 MB maximum per packet. Target rate limits and stream budgets are enforced automatically.</div></form></div><div class="packet-card"><div class="section-head"><h3 class="section-title">Live packet path</h3><span id="packetStreamBadge" class="packet-state-pill idle" role="status" aria-live="polite">IDLE</span></div><div id="packetFlow" class="packet-flow" aria-live="polite"><div class="packet-flow-empty">Send a packet to see its route.</div></div><div id="packetStatus" class="packet-status" aria-live="polite">No packet activity yet.</div><p class="small packet-ack-note">The TCP write callback confirms local socket completion, not application-level receipt by the remote server.</p></div></div><div class="packet-card packet-pool-card"><div class="section-head"><div><h3 class="section-title">Coordinated worker pool</h3><div class="small">Run one bounded test across existing Bot Fleet sessions.</div></div><span id="packetPoolBadge" class="packet-state-pill idle" role="status">IDLE</span></div><p class="packet-pool-note">Select 2–4 already-connected worker sessions. Every worker must target the same host and port, and that exact host must be listed in FILBOT_PACKET_LAB_TRUSTED_IPS. Aggregate ceilings apply across the whole pool; workers do not auto-create replacement connections. A disconnected worker drops out while remaining active workers continue. Duration and packet/byte budgets stop the pool automatically.</p><div class="packet-pool-grid"><label>Worker sessions<select id="packetPoolWorkers" multiple size="4" aria-label="Select two to four worker sessions"></select></label><div style="display:grid;gap:9px"><label>Aggregate packets / sec<input id="packetPoolPps" type="number" min="2" max="80" step="1" value="2"></label><label>Aggregate bytes / sec<input id="packetPoolBps" type="number" min="256" max="2000000" step="1" value="1024"></label><label>Duration (ms)<input id="packetPoolDuration" type="number" min="1000" max="30000" step="1000" value="5000"></label><label>Total packet budget<input id="packetPoolPackets" type="number" min="2" max="2000" step="1" value="20"></label><label>Total byte budget<input id="packetPoolBytes" type="number" min="2048" max="8388608" step="1024" value="65536"></label></div></div><div class="packet-actions" style="margin-top:10px"><button type="button" class="primary" id="packetPoolStart">Start worker pool</button><button type="button" id="packetPoolStop">Emergency stop pool</button><span class="small" id="packetPoolSelectionNote">Choose at least two connected bot sessions.</span></div><div id="packetPoolStatus" class="packet-status packet-pool-status" aria-live="polite">No worker-pool activity yet.</div></div><div class="packet-card packet-activity-card"><div class="section-head"><div><h3 class="section-title">Packet activity log</h3><div class="small">Recent attempts · validation, protocol serialization and TCP transport events</div></div><span class="count" id="packetLogCount">0</span></div><div class="packet-log-toolbar"><select id="packetLogFilter" aria-label="Filter Packet Lab logs"><option value="all">All events</option><option value="errors">Errors only</option><option value="transport">Protocol / TCP</option></select><input id="packetLogSearch" type="search" placeholder="Search packet, stage or error…"><button type="button" id="packetLogCopy">Copy logs</button></div><div id="packetLogContent" class="packet-log-content" aria-live="polite"><div class="packet-log-empty">No Packet Lab events yet.</div></div><p class="small">Shows the latest 20 packet attempts for the selected bot. Rejected preflight requests are included. Raw packet bodies are never copied into this log.</p></div></section>
<section id="dashboard-settings" class="view hidden"><div class="section-head"><div></div><span class="small">Private local configuration</span></div><form id="dashboardSettingsForm" class="card settings-workspace" style="display:grid;gap:14px"><div><h3 class="settings-group-title">Server access</h3><label class="settings-field">Authorized server targets (one host:port per line)<textarea id="settingsAllowedServers" spellcheck="false" placeholder="mc.example.net:25565"></textarea><span class="small">A bot can connect only to an exact authorized endpoint.</span></label></div><div><h3 class="settings-group-title">Connection defaults</h3><div class="settings-grid"><label class="settings-field">Minecraft version<input id="settingsDefaultVersion" value="1.20.4"></label><label class="settings-field">Auto-auth attempts<input id="settingsAutoAuth" type="number" min="0" max="10" value="0"></label><label class="settings-field">Force-auth mode<select id="settingsForceAuth"><option value="">Disabled</option><option value="login">Login</option><option value="register">Register</option></select></label><label class="settings-field">Player profile<select id="settingsDefaultProfile"><option value="">Inherit / unset</option><option value="default">Default</option><option value="boy">Boy</option><option value="cool-girl">Cool girl</option><option value="man">Man</option><option value="cool-boy">Cool boy</option></select></label><label class="settings-field">Agent mode<select id="settingsAgentMode"><option value="">Inherit / unset</option><option value="default">Default</option><option value="llm">LLM</option><option value="hybrid">Hybrid</option><option value="assisted">Assisted</option></select></label><label class="settings-field">Chat mode<select id="settingsChatMode"><option value="">Inherit / unset</option><option value="off">Off</option><option value="canned">Canned</option><option value="ai">AI</option></select></label><label class="settings-field">Social mode<select id="settingsSocialMode"><option value="">Inherit / unset</option><option value="off">Off</option><option value="quiet">Quiet</option><option value="balanced">Balanced</option><option value="active">Active</option></select></label><label class="settings-field">Chat cooldown (ms)<input id="settingsChatCooldown" type="number" min="10000" max="600000" step="1000" value="10000"></label></div></div><div><h3 class="settings-group-title">AI connection</h3><div class="settings-grid"><label class="settings-field">AI provider<select id="settingsAiProvider"><option value="">Inherit / unset</option><option value="ollama">Ollama</option><option value="openai-compatible">OpenAI-compatible</option></select></label><label class="settings-field">AI model<input id="settingsAiModel" placeholder="qwen2.5:7b"></label><label class="settings-field">AI base URL<input id="settingsAiBaseUrl" placeholder="http://127.0.0.1:11434"></label></div><p class="small">API keys remain in the private environment and are never shown or stored here.</p></div><div><h3 class="settings-group-title">Permissions</h3><div class="settings-checks"><label><input id="settingsOwnerOnly" type="checkbox"> Owner-only interaction</label><label><input id="settingsAllowWorldChanges" type="checkbox"> Allow world changes</label><label><input id="settingsAllowCreativeFollowFlight" type="checkbox"> Allow creative follow flight</label></div></div><details class="settings-advanced"><summary>Advanced agent, scheduling and AI settings</summary><div class="settings-grid"><label class="settings-field">Agent goal<input id="settingsGoal" placeholder="auto, collect_logs, follow:Player"></label><label class="settings-field">Profile directory<input id="settingsProfileDir" placeholder="./data/profiles"></label><label class="settings-field">Social identity policy<select id="settingsSocialIdentityPolicy"><option value="">Inherit / unset</option><option value="disabled">Disabled</option><option value="session">Session</option></select></label><label class="settings-field">Chat control users<input id="settingsChatControlUsers" placeholder="PlayerOne,PlayerTwo"></label><label class="settings-field">Chat requests / minute<input id="settingsChatMaxRequestsPerMinute" type="number" min="1" max="600" placeholder="20"></label><label class="settings-field">Concurrent chat requests<input id="settingsChatMaxConcurrentRequests" type="number" min="1" max="16" placeholder="4"></label><label class="settings-field">Chat send interval (ms)<input id="settingsChatSendInterval" type="number" min="500" max="60000" placeholder="1500"></label><label class="settings-field">Memory shutdown timeout (ms)<input id="settingsMemoryShutdownTimeout" type="number" min="1000" max="120000" placeholder="10000"></label><label class="settings-field">Social memory directory<input id="settingsSocialMemoryDir" placeholder="./data/social-memory"></label><label class="settings-field">Schedule online time<input id="settingsScheduleOnlineTime" placeholder="12:00"></label><label class="settings-field">Schedule offline time<input id="settingsScheduleOfflineTime" placeholder="00:00"></label><label class="settings-field">Schedule timezone<input id="settingsScheduleTimezone" placeholder="Europe/Berlin or system"></label><label class="settings-field">AI API key environment variable<input id="settingsAiApiKeyEnv" placeholder="GROQ_API_KEY"></label><label class="settings-field">AI secondary provider<select id="settingsAiSecondaryProvider"><option value="">Disabled / unset</option><option value="ollama">Ollama</option><option value="openai-compatible">OpenAI-compatible</option></select></label><label class="settings-field">AI secondary model<input id="settingsAiSecondaryModel"></label><label class="settings-field">AI secondary base URL<input id="settingsAiSecondaryBaseUrl" placeholder="https://api.example.com/v1"></label><label class="settings-field">Secondary API key ENV name<input id="settingsAiSecondaryApiKeyEnv" placeholder="SECONDARY_API_KEY"></label><label class="settings-field">Profile analysis endpoint ID<input id="settingsAiProfileAnalysisEndpoint" placeholder="profile-ollama"></label><label class="settings-field">AI request timeout (ms)<input id="settingsAiTimeout" type="number" min="100" max="60000" placeholder="60000"></label><label class="settings-field">AI queue timeout (ms)<input id="settingsAiQueueTimeout" type="number" min="1000" max="120000" placeholder="120000"></label><label class="settings-field">AI turn timeout (ms)<input id="settingsAiTurnTimeout" type="number" min="1000" max="600000" placeholder="600000"></label><label class="settings-field">Reasoning effort<select id="settingsAiReasoningEffort"><option value="">Inherit / unset</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label><label class="settings-field">Maximum queued AI requests<input id="settingsAiMaxQueued" type="number" min="1" max="128" placeholder="128"></label><label class="settings-field">Maximum active AI requests<input id="settingsAiMaxActive" type="number" min="1" max="32" placeholder="8"></label><label class="settings-field">Maximum requests per model<input id="settingsAiMaxPerModel" type="number" min="1" max="32" placeholder="4"></label><label class="settings-field">Maximum requests per category<input id="settingsAiMaxPerCategory" type="number" min="1" max="128" placeholder="64"></label><label class="settings-field">Chat output tokens<input id="settingsAiChatMaxOutputTokens" type="number" min="128" max="65536" placeholder="1024"></label><label class="settings-field">Tool output tokens<input id="settingsAiToolMaxOutputTokens" type="number" min="128" max="65536" placeholder="512"></label><label class="settings-field">AI budget mode<select id="settingsAiBudgetMode"><option value="">Inherit / unset</option><option value="off">Off</option><option value="warn">Warn</option><option value="strict">Strict</option></select></label><label class="settings-field">Decision interval (ms)<input id="settingsDecisionInterval" type="number" min="1000" max="300000" placeholder="10000"></label><label class="settings-field">AI usage directory<input id="settingsAiUsageDir" placeholder="./data/ai-usage"></label><label class="settings-field">AI endpoint pool (JSON)<textarea id="settingsAiEndpoints" spellcheck="false" placeholder='[{"id":"local","provider":"ollama","model":"qwen2.5:7b","baseUrl":"http://127.0.0.1:11434","apiKeyEnv":""}]'></textarea></label><label class="settings-field">Model limits (JSON)<textarea id="settingsAiModelLimits" spellcheck="false" placeholder='{"qwen2.5:7b":{"context":32768,"maxInput":12000,"maxOutput":4096,"margin":512}}'></textarea></label><label class="settings-field">AI rate limits (JSON)<textarea id="settingsAiRateLimits" spellcheck="false" placeholder='{"providers":{"groq-account-1":{"requestsPerMinute":30,"tokensPerMinute":8000}}}'></textarea></label></div><p class="small">API key values are never stored here. Enter environment-variable names only. Strict budgets require matching quota limits in the deployment environment. Endpoint pools require valid model limits for every configured model.</p></details><div><h3 class="settings-group-title">Additional agent flags</h3><label class="settings-field">Other supported CLI flags<textarea id="settingsAgentFlags" spellcheck="false" placeholder="--ai-budget-mode warn --decision-interval 10000"></textarea><span class="small">Use this for any option not shown above. The server validates every flag; nothing is executed through a shell.</span></label><div class="settings-checks"><span class="small">Unchecked permission switches inherit the process environment defaults.</span></div></div><div class="actions"><button type="submit" class="primary" id="saveDashboardSettings">Save settings</button><span class="small" id="dashboardSettingsStatus" aria-live="polite"></span></div></form></section>
<section id="overview" class="view">
<div class="grid overview-kpis">
 <div class="card stat"><div class="label">Fleet sessions</div><div class="value" id="fleetTotal">0</div><div class="small">Configured bot sessions</div></div>
 <div class="card stat"><div class="label">Connected</div><div class="value" id="fleetConnected">0</div><div class="small">Minecraft play state</div></div>
 <div class="card stat"><div class="label">Connecting</div><div class="value" id="fleetConnecting">0</div><div class="small">Starting or retrying</div></div>
 <div class="card stat"><div class="label">Offline</div><div class="value" id="fleetOffline">0</div><div class="small">Disconnected or stopped</div></div>
</div>
<div class="overview-layout">
 <div class="card overview-card">
  <div class="overview-selected-head"><div><div class="eyebrow">SELECTED SESSION</div><h3 class="overview-selected-title" id="overviewSelectedTitle">No bot selected</h3><div class="overview-selected-subtitle" id="sServer">Server not available</div></div><span class="overview-state-pill offline" id="sStatusPill"><i class="dot" id="sStatusDot"></i><span id="sConnection">Offline</span></span></div>
  <div class="overview-metric-grid">
   <div class="overview-metric"><div class="label">Username</div><div class="value" id="sUsername">—</div></div>
   <div class="overview-metric"><div class="label">Uptime</div><div class="value" id="sUptime">—</div></div>
   <div class="overview-metric"><div class="label">Latency</div><div class="value" id="sPing">—</div></div>
   <div class="overview-metric"><div class="label">Players online</div><div class="value" id="sPlayers">—</div></div>
   <div class="overview-metric"><div class="label">Health / Food</div><div class="value" id="sVitals">—</div></div>
   <div class="overview-metric"><div class="label">Dimension</div><div class="value" id="sDimension">—</div></div>
   <div class="overview-metric"><div class="label">Position</div><div class="value" id="sPosition">—</div></div>
   <div class="overview-metric"><div class="label">Protocol state</div><div class="value" id="sProtocol">—</div></div>
   <div class="overview-metric"><div class="label">Dashboard access</div><div class="value" id="sPanel">Authenticated</div></div>
  </div>
 </div>
 <div class="card overview-card"><div class="section-head"><div><h3 class="section-title">Bot sessions</h3><div class="section-note">Select a bot to switch the active workspace.</div></div><span class="count" id="overviewBotCount">0</span></div><div id="overviewBotList" class="overview-bot-list"><!--OVERVIEW_BOT_ITEMS--></div></div>
</div>
<div class="card section overview-proxy-card" id="overviewProxyCard">
   <div class="section-head">
    <div><h3 class="section-title">Proxy infrastructure</h3><div class="section-note">Live inventory and queue health · queued proxies are removed after 3 consecutive failures.</div></div>
    <div class="actions"><span id="overviewProxyState" class="overview-proxy-state">NOT LOADED</span><button type="button" data-jump="proxy-pool">Open Proxy Pool →</button></div>
   </div>
   <div class="overview-proxy-grid">
    <div class="overview-proxy-stat"><span>Fetched</span><strong id="overviewProxyReceived">—</strong><small>Latest source pull</small></div>
    <div class="overview-proxy-stat"><span>Main queue</span><strong id="overviewProxyMain">—</strong><small>Healthy active proxies</small></div>
    <div class="overview-proxy-stat"><span>Waiting queue</span><strong id="overviewProxyWaiting">—</strong><small>Healthy reserve proxies</small></div>
    <div class="overview-proxy-stat"><span>Removed</span><strong id="overviewProxyRemoved">—</strong><small>Failed three checks in a row</small></div>
   </div>
   <div class="overview-proxy-footer"><span id="overviewProxyTracked">Currently tracked: —</span><span id="overviewProxyUpdated">Waiting for pool status</span></div>
  </div>
  <div class="card section"><div class="section-head"><h3 class="section-title">Connection diagnostics</h3></div><div class="overview-diagnostics">
 <div class="overview-diagnostic"><div class="label">Last kick / disconnect</div><strong id="sLastReason">No recent disconnect</strong></div>
 <div class="overview-diagnostic"><div class="label">Next retry</div><strong id="sNextRetry">No retry scheduled</strong></div>
 <div class="overview-diagnostic"><div class="label">Retry strategy</div><strong id="sRetryPolicy">—</strong></div>
 <div class="overview-diagnostic"><div class="label">Last status update</div><strong id="sUpdatedAt">—</strong></div>
</div></div></section>
<section id="proxy-pool" class="view hidden">
 <div class="section-head"><span class="small" id="proxyPoolUpdatedAt">Not loaded</span></div>
 <div class="proxy-pool-layout">
  <div class="proxy-pool-card"><form id="proxyPoolForm" style="display:grid;gap:11px">
   <label class="settings-field">Proxy repository URLs (one GitHub repository or raw file URL per line)<textarea id="proxyPoolSources" class="proxy-source-list" spellcheck="false" placeholder="https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt&#10;https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt"></textarea></label><div class="proxy-pool-actions"><button type="button" id="proxyPoolAddSources">Add recommended sources</button><span class="small">Protocol-specific feeds are preferred; mixed lists must include explicit schemes.</span></div>
   <div><h3 class="settings-group-title">Minecraft test target</h3><div class="proxy-pool-grid"><label>Server host<input id="proxyPoolHost" maxlength="253" placeholder="mc.example.net" required></label><label>Port<input id="proxyPoolPort" type="number" min="1" max="65535" value="25565" required></label><label>Minecraft version<input id="proxyPoolVersion" value="1.20.4" required></label><label>Maximum status ping (ms)<input id="proxyPoolMaxPing" type="number" min="1" max="5000" value="1000" required><span class="small">1,000 ms is a practical starting point for public proxies; lower limits reject distant routes.</span></label></div></div>
   <div><h3 class="settings-group-title">Workers and health policy</h3><div class="proxy-pool-grid"><label>Concurrent tests per batch<input id="proxyPoolWorkers" type="number" min="1" max="1000" value="1000"><span class="small">Up to 1,000 simultaneous probes. High values can trigger target-server throttling or cause unstable results.</span></label><label>Auto Setup interval (ms)<input id="proxyPoolInterval" type="number" min="5000" max="60000" step="1000" value="5000"></label><label>Remove after consecutive failures<input id="proxyPoolFailures" type="number" min="1" max="10" value="3"><span class="small">Default: remove from inventory after 3 consecutive failed health checks. A successful check resets the counter.</span></label><label>Proxy connection timeout (ms)<input id="proxyPoolTimeout" type="number" min="500" max="30000" step="250" value="7000"><span class="small">Connection timeout only; this is not the ping limit.</span></label><label>Status quality samples<input id="proxyPoolQualitySamples" type="number" min="1" max="7" step="1" value="3"><span class="small">Repeated status checks estimate jitter and intermittent failures.</span></label></div></div>
   <div class="proxy-pool-actions"><button type="submit" class="primary" id="proxyPoolSave">Save configuration</button><span class="small" id="proxyPoolSaveStatus" aria-live="polite"></span></div>
  </form>
  <div class="proxy-pool-actions"><button type="button" id="proxyPoolPull">Pull repositories</button><button type="button" id="proxyPoolTest">Test all proxies</button><span id="proxyPoolTestProgress" class="small" aria-live="polite">3 status samples · jitter-aware ranking</span><button type="button" id="proxyPoolAuto">Auto Setup: OFF</button><button type="button" class="primary" id="proxyPoolStart">Start assignments</button><button type="button" id="proxyPoolStop">Stop / release</button><button type="button" id="proxyPoolClearInvalid">Clear invalid (0)</button><button type="button" id="proxyPoolClear" class="danger">Clear Proxy Pool</button></div>
  <p class="small" style="margin:9px 0 0">Manual Test repeats Minecraft Status probes to estimate latency, jitter and failed samples. Login-stage results are diagnostic only and do not mark a reachable tunnel invalid. Auto Setup health checks use status pings only. Target must be authorized in Dashboard Settings.</p><div id="proxyPoolError" class="proxy-error" role="status" aria-live="polite"></div></div>
  <div class="proxy-pool-card"><div class="section-head"><div><h3 class="section-title">Pool overview</h3><div class="section-note">Healthy proxies are split between active and reserve queues.</div></div><span class="count" id="proxyPoolRunning">STOPPED</span></div>
   <div class="proxy-pool-kpis"><div class="proxy-pool-kpi"><div class="label">Fetched</div><strong id="proxyPoolTotal">0</strong></div><div class="proxy-pool-kpi"><div class="label">Main queue</div><strong id="proxyPoolActive">0</strong></div><div class="proxy-pool-kpi"><div class="label">Waiting queue</div><strong id="proxyPoolReserve">0</strong></div><div class="proxy-pool-kpi"><div class="label">Removed</div><strong id="proxyPoolRemoved">0</strong></div></div>
   <div class="section" style="margin-top:12px"><div class="section-head"><h3 class="section-title">Assigned groups</h3><span class="count" id="proxyPoolGroupCount">0</span></div><div id="proxyPoolGroups" class="proxy-groups"><div class="small">No assignments yet.</div></div></div>
  </div>
 </div>
 <div class="proxy-pool-card section"><div class="section-head"><div><h3 class="section-title">Proxy inventory</h3><div class="section-note">Browse the pool in pages; only the visible page is refreshed live.</div></div><span class="count" id="proxyPoolProxyCount">0</span></div><div class="proxy-pool-actions"><span class="small" id="proxyPoolPageInfo">No proxies loaded</span><button type="button" id="proxyPoolPrev" disabled>Previous</button><button type="button" id="proxyPoolNext" disabled>Next</button></div><div class="proxy-table-wrap"><table class="proxy-table"><thead><tr><th>Endpoint</th><th>Protocol</th><th>State</th><th>Median ping</th><th>Jitter</th><th>Loss</th><th>Quality</th><th>Connect</th><th>Failures</th><th>Last checked</th><th>Login probe</th></tr></thead><tbody id="proxyPoolTable"><tr><td colspan="11" class="small">Pull a repository to load proxy endpoints.</td></tr></tbody></table></div></div>
 <div class="proxy-pool-layout section"><div class="proxy-pool-card"><div class="section-head"><h3 class="section-title">Main queue</h3><span class="count" id="proxyPoolActiveListCount">0</span></div><div id="proxyPoolActiveList" class="proxy-queue-list"><div class="small">No active proxies.</div></div></div><div class="proxy-pool-card"><div class="section-head"><h3 class="section-title">Waiting queue</h3><span class="count" id="proxyPoolReserveListCount">0</span></div><div id="proxyPoolReserveList" class="proxy-queue-list"><div class="small">No reserve proxies.</div></div></div></div>
</section>

<section id="files" class="view hidden">
 <div class="section-head"><div></div><div class="files-toolbar"><input id="fileSearch" type="search" placeholder="Filter files…"><span id="fileCount" class="count">0</span></div></div>
 <div class="card storage-health-card"><div class="storage-health-head"><strong>Runtime data</strong><span id="storageHealthState" class="storage-health-state">Checking…</span></div><div class="storage-health-grid"><div><span class="small">Data directory</span><strong id="storageDataPath">data/</strong></div><div><span class="small">Saved bots</span><strong id="storageBotCounts">—</strong></div><div><span class="small">Bot definitions</span><strong id="storageBotFile">—</strong></div></div><div id="storageRestoreErrors" class="storage-restore-errors hidden"></div><div id="storageVolumeHint" class="small">For data to survive a deployment, mount a persistent volume at the data directory shown above.</div></div>
 <div class="card backup-card backup-options-card"><div class="backup-options-head"><div><h3 class="section-title">Create backup</h3></div><button id="backup2" class="primary" type="button">Create archive</button></div>
  <div class="backup-scope-grid">
   <label><input type="checkbox" data-backup-scope value="dashboard" checked> Dashboard settings &amp; AI settings</label>
   <label><input type="checkbox" data-backup-scope value="bots" checked> Bot configurations &amp; per-bot preferences</label>
   <label><input type="checkbox" data-backup-scope value="proxy" checked> Proxy Pool inventory</label>
   <label><input type="checkbox" data-backup-scope value="logs" checked> Structured logs</label>
   <label><input type="checkbox" data-backup-scope value="offline" checked> Offline chat logs</label>
   <label><input type="checkbox" data-backup-scope value="ai" checked> AI usage &amp; agent memory</label>
   <label><input type="checkbox" data-backup-scope value="profiles" checked> Encrypted player &amp; social profiles</label>
  </div><div id="backupStatus" class="small" aria-live="polite">Sensitive credentials and private keys are excluded.</div>
 </div>
 <div class="card" style="padding:0"><div id="fileList" class="table-wrap"><div class="muted" style="padding:14px">Loading…</div></div></div>
</section>
</main></div>
<div id="botDialog" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="botDialogTitle"><div class="modal-card bot-drawer"><div class="bot-drawer-head"><div class="bot-drawer-heading"><div class="bot-drawer-kicker" id="botDrawerKicker">BOT WORKSPACE</div><h2 id="botDialogTitle">Bot session</h2><p id="botDialogDescription" class="small">Inspect this bot and manage its settings.</p></div><button id="closeBotDialog" type="button" class="icon" aria-label="Close bot details"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div><div id="botDrawerSummary" class="bot-drawer-summary"></div><div id="botDrawerNav" class="bot-drawer-nav"><div class="bot-section-heading"><span>OPERATIONS</span><small>Manage this session</small></div><div class="bot-drawer-nav-buttons">
<button type="button" data-view="console"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 5h16v11H4z M8 20h8 M12 16v4 M7 9l3 2-3 2 M13 13h3"/></svg><span class="bot-nav-copy"><strong>Console</strong><small>Live chat & commands</small></span><b>↗</b></button>
<button type="button" data-view="tools"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M14.7 6.3a5 5 0 0 0-6.4 6.4L3 18l3 3 5.3-5.3a5 5 0 0 0 6.4-6.4l-3 3-3-3z"/></svg><span class="bot-nav-copy"><strong>Tools</strong><small>Runtime actions</small></span><b>↗</b></button>
<button type="button" data-view="ai-context"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3a7 7 0 0 0-4 12.7V19h8v-3.3A7 7 0 0 0 12 3z M9 22h6 M9 9h.01 M15 9h.01 M9 13h6"/></svg><span class="bot-nav-copy"><strong>AI context</strong><small>Memory & behaviour</small></span><b>↗</b></button>
<button type="button" data-view="developer-tools"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 8 4 12l4 4 M16 8l4 4-4 4 M14 5l-4 14"/></svg><span class="bot-nav-copy"><strong>Code tools</strong><small>Developer utilities</small></span><b>↗</b></button>
<button type="button" data-view="packets"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9"/></svg><span class="bot-nav-copy"><strong>Packet Lab</strong><small>Traffic & packet inspection</small></span><b>↗</b></button>
<button type="button" data-view="logs"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h5"/></svg><span class="bot-nav-copy"><strong>Logs</strong><small>Events & diagnostics</small></span><b>↗</b></button>
<button type="button" id="botDashboardSettingsTab" data-view="dashboard-settings"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.7 2.9-.2-.1a1.7 1.7 0 0 0-1.8.2l-.2.1h-3.4l-.1-.2a1.7 1.7 0 0 0-1.6-1l-.2.1-2.9-1.7.1-.2a1.7 1.7 0 0 0-.2-1.8l-.1-.2v-3.4l.2-.1a1.7 1.7 0 0 0 1-1.6l-.1-.2 1.7-2.9.2.1a1.7 1.7 0 0 0 1.8-.2l.2-.1h3.4l.1.2a1.7 1.7 0 0 0 1.6 1l.2-.1 2.9 1.7-.1.2a1.7 1.7 0 0 0 .2 1.8l.1.2z"/></svg><span class="bot-nav-copy"><strong>Settings</strong><small>Connection & agent config</small></span><b>↗</b></button>
</div></div><div id="botPrimaryNotice" class="bot-primary-notice hidden">The primary bot inherits its connection and agent settings from the process environment. Its connection settings are read-only here.</div><form id="botForm" class="hidden" novalidate><div class="bot-form-scroll"><section class="bot-form-section"><div class="bot-form-section-head"><span class="bot-form-step">01</span><div><h3>Connection</h3><p>Where this Bot should connect.</p></div></div><p class="bot-form-hint">Server host and Minecraft username are required. Grey text is an example, not a saved value.</p><div class="modal-form"><label>Server host<input id="botHost" maxlength="253" required placeholder="mc.example.net"></label><label>Port<input id="botPort" type="number" min="1" max="65535" value="25565" required></label><label>Minecraft username<input id="botUsername" maxlength="16" required placeholder="BotTwo"></label><label>Minecraft version<input id="botVersion" value="1.20.4" required placeholder="1.20.4"></label><label>Auto-auth attempts<input id="botAutoAuth" type="number" min="0" max="10" value="0"></label><label>Force auth mode<select id="botForceAuth"><option value="">Disabled</option><option value="login">Login</option><option value="register">Register</option></select></label><label>Worker 1 proxy<input id="botProxyWorker1" maxlength="512" spellcheck="false" placeholder="socks5://1.2.3.4:1080"></label><label>Worker 2 proxy<input id="botProxyWorker2" maxlength="512" spellcheck="false" placeholder="http://8.8.8.8:8080"></label></div><p class="bot-form-hint">Use two different public proxy endpoints. Workers alternate after disconnect; only one Minecraft session is active at a time. Leave both empty for a direct connection.</p></section><section class="bot-form-section"><div class="bot-form-section-head"><span class="bot-form-step">02</span><div><h3>Agent behaviour</h3><p>Choose the runtime personality and chat modes.</p></div></div><div class="bot-agent-grid"><label>Profile<select id="botProfile"><option value="">Use default</option><option value="default">Default</option><option value="boy">Boy</option><option value="cool-girl">Cool girl</option><option value="man">Man</option><option value="cool-boy">Cool boy</option></select></label><label>Agent mode<select id="botAgent"><option value="">Use default</option><option value="default">Default</option><option value="off">Off</option><option value="llm">LLM</option><option value="hybrid">Hybrid</option><option value="assisted">Assisted</option></select></label><label>Chat mode<select id="botChatMode"><option value="">Use default</option><option value="off">Off</option><option value="ai">AI</option><option value="manual">Manual</option></select></label><label>Social mode<select id="botSocialMode"><option value="">Use default</option><option value="off">Off</option><option value="on">On</option><option value="auto">Auto</option></select></label><label>AI model<input id="botAiModel" placeholder="e.g. qwen2.5:7b"></label><label>AI base URL<input id="botAiBaseUrl" placeholder="http://127.0.0.1:11434"></label><label>AI timeout (ms)<input id="botAiTimeout" type="number" min="1" placeholder="Use default"></label></div><div class="bot-toggle-grid"><label class="bot-toggle"><input id="botOwnerOnly" type="checkbox"><span class="bot-toggle-mark"></span><span><strong>Owner only</strong><small>Restrict agent commands to the owner.</small></span></label><label class="bot-toggle"><input id="botAllowWorldChanges" type="checkbox"><span class="bot-toggle-mark"></span><span><strong>Allow world changes</strong><small>Permit configured world-changing actions.</small></span></label></div><details class="bot-advanced"><summary>Advanced flags <span>Preserve other supported CLI flags</span></summary><textarea id="botAgentFlags" spellcheck="false" placeholder="--chat-cooldown 60000 --ai-api-key-env GROK_API_KEY"></textarea></details></section></div><div class="modal-actions bot-form-actions"><span id="botFormStatus" class="small" aria-live="polite"></span><button type="button" id="cancelBotDialog">Cancel</button><button type="submit" class="primary" id="createBotSubmit">Add and connect</button></div></form><div id="botDrawerActions" class="bot-drawer-actions"><button type="button" id="botDrawerEdit" class="secondary"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 16.5V20h3.5L19 8.5 15.5 5z M13.5 7l3.5 3.5"/></svg><span>Edit settings</span></button><button type="button" id="botDrawerOkay" class="primary">OK</button></div></div></div>
<div id="toast" class="toast hidden"></div>
<script id="dashboard-bootstrap" type="application/json">__DASHBOARD_BOOTSTRAP__</script>
<script>
const $=id=>document.getElementById(id);let dashboardBootstrap={rendered:false,bots:[],activeBotId:"primary"};try{const node=document.getElementById("dashboard-bootstrap");if(node)dashboardBootstrap=JSON.parse(node.textContent)}catch(_){}let dashboardAccess={account:'primary',visitor:false,disabledSections:[],sectionMessages:{},defaultSectionMessage:''};let dashboardAccessObserver=null;let poll=null;let packetFlowPoll=null;let currentView="overview";let eventFilter="all";let latestConsoleChat=[];let latestConsoleEvents=[];let activeBotId=String(dashboardBootstrap.activeBotId||"primary");let botSessions=Array.isArray(dashboardBootstrap.bots)?dashboardBootstrap.bots:[];let botSessionsSnapshot=JSON.stringify(botSessions);let botListLoadPromise=null;let botListLastRefresh=0;let editingBotId=null;let editingBotProxyUrl="";let proxyPoolState=null;let proxyPoolSaving=false;let packetCatalogEntries=[];let packetLoadedPayload=null;let packetLoadedFileName="";let packetLogFlows=[];let packetClientLogFlows=[];let packetClientLogSequence=0;let packetClientLastError=null;let packetLogExportText="";let packetPoolLastError="";let fileCache=[];let logFiles=[];let selectedLog="";let selectedLogLines=[];let logsLastLoaded=0;let logsLoading=false;let toolCatalog=[];let currentToolName="";let toolsLoaded=false;let toolsLoadPromise=null;let toolSubmitting=false;
let developerToolCatalog=[];let developerToolContext={};let currentDeveloperToolId="";let developerToolsLoaded=false;let developerToolsLoadPromise=null;let developerToolSubmitting=false;let lastDeveloperToolResult=null;let overviewProxyLastRefresh=0;let overviewProxyLoading=false;let proxyPoolPage=1;const proxyPoolPageSize=50;let proxyPoolPageLoading=false;let proxyPoolProgressLoading=false;let proxyPoolPageLastRefresh=0;
function toast(message){$("toast").textContent=message;$("toast").classList.remove("hidden");clearTimeout(toast.timer);toast.timer=setTimeout(()=>$("toast").classList.add("hidden"),3200)}
async function api(url,options={}){const method=String(options.method||"GET").toUpperCase();const pathname=new URL(url,location.origin).pathname;if(dashboardAccess.visitor&&!["GET","HEAD","OPTIONS"].includes(method)&&pathname!=="/api/logout")throw new Error("Visitor mode is read-only");const headers=new Headers(options.headers||{});headers.set("x-filbot-active-bot",activeBotId);const r=await fetch(url,{credentials:"same-origin",...options,headers});if(r.status===401){showLogin();throw new Error("Session expired")}if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.error||"Request failed")}return r}
function showLogin(){if(dashboardAccessObserver){dashboardAccessObserver.disconnect();dashboardAccessObserver=null}dashboardAccess={account:"primary",visitor:false,disabledSections:[],sectionMessages:{},defaultSectionMessage:""};document.body.classList.remove("visitor-mode");$("app").classList.add("hidden");$("login").classList.remove("hidden");if(poll)clearInterval(poll);if(packetFlowPoll){clearInterval(packetFlowPoll);packetFlowPoll=null}}
function isSectionDisabled(name){return dashboardAccess.account==="secondary"&&dashboardAccess.disabledSections.includes(name)}
function sectionAccessMessage(name){return dashboardAccess.sectionMessages[name]||dashboardAccess.defaultSectionMessage||"This section is disabled for this account."}
function lockVisitorControls(root){if(!root||typeof root.querySelectorAll!=="function")return;const selector="button,input,select,textarea";const lock=control=>{if(!(control instanceof HTMLElement)||control.matches("#logout,[data-view],[data-jump],.bot-session-select,#toolBack"))return;if(control.disabled!==true){control.disabled=true;control.setAttribute("aria-disabled","true")}control.classList.add("visitor-controls-locked")};if(root.matches&&root.matches(selector))lock(root);root.querySelectorAll(selector).forEach(lock)}
function applyDashboardAccess(data){dashboardAccess={account:data.account==="secondary"?"secondary":"primary",visitor:data.account==="secondary"&&data.visitor===true,disabledSections:Array.isArray(data.disabledSections)?data.disabledSections.filter(x=>typeof x==="string"):[],sectionMessages:data.sectionMessages&&typeof data.sectionMessages==="object"?data.sectionMessages:{},defaultSectionMessage:typeof data.defaultSectionMessage==="string"?data.defaultSectionMessage:""};document.body.classList.toggle("visitor-mode",dashboardAccess.visitor);$("visitorBanner").classList.toggle("hidden",!dashboardAccess.visitor);const botSettingsTab=$("botDashboardSettingsTab");if(botSettingsTab)botSettingsTab.classList.toggle("hidden",data.dashboardBase!==true);document.querySelectorAll("[data-view]").forEach(button=>{const locked=isSectionDisabled(button.dataset.view);button.classList.toggle("section-nav-locked",locked);let icon=button.querySelector(".nav-lock");if(locked&&!icon){icon=document.createElement("span");icon.className="nav-lock";icon.setAttribute("aria-label","Locked");icon.title="Restricted for this account";icon.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';button.append(icon)}else if(!locked&&icon)icon.remove()});if(isSectionDisabled("bots")){$("botWorkspaceList").replaceChildren();const notice=document.createElement("div");notice.className="section-access-notice";notice.textContent=sectionAccessMessage("bots");$("botWorkspaceList").append(notice);$("addBotButton").classList.add("hidden")}else{$("addBotButton").classList.remove("hidden")}if(dashboardAccess.visitor){lockVisitorControls($("app"));if(!dashboardAccessObserver&&typeof MutationObserver==="function"){dashboardAccessObserver=new MutationObserver(records=>{for(const record of records){if(record.type==="attributes"){lockVisitorControls(record.target.parentElement||$("app"));continue}for(const node of record.addedNodes)if(node.nodeType===1)lockVisitorControls(node)}});dashboardAccessObserver.observe($("app"),{childList:true,subtree:true,attributes:true,attributeFilter:["disabled"]})}}}
function showApp(){$("login").classList.add("hidden");$("app").classList.remove("hidden");fetch("/api/session",{credentials:"same-origin",cache:"no-store"}).then(r=>r.ok?r.json():Promise.reject(new Error("Session expired"))).then(d=>{applyDashboardAccess(d);syncRoute();if(!isSectionDisabled("bots")){if(dashboardBootstrap.rendered){renderPacketPoolWorkers();botListLastRefresh=Date.now()}else loadBots();loadDashboardSettingsDefaults()}if(!isSectionDisabled("overview"))refreshCurrent();if(poll)clearInterval(poll);poll=setInterval(()=>{if(!isSectionDisabled("overview"))refresh();if(!isSectionDisabled("bots")&&Date.now()-botListLastRefresh>=5000&&["overview","bots","packets"].includes(currentView))loadBots();if(currentView==="console"&&!isSectionDisabled("console"))loadConsole();else if(currentView==="proxy-pool"&&!isSectionDisabled("proxy-pool"))refreshProxyPoolProgress();else if(currentView==="logs"&&!isSectionDisabled("logs")&&Date.now()-logsLastLoaded>5000)loadLogs();if(dashboardAccess.visitor)lockVisitorControls($("app"))},2500)}).catch(()=>showLogin())}
fetch("/api/login/mode",{credentials:"same-origin"}).then(r=>r.ok?r.json():null).then(data=>{if(data)$("credential").placeholder=data.mode==="dashboard_password"?"Dashboard password":"Temporary Owner code"}).catch(()=>{});
$("loginForm").onsubmit=async e=>{e.preventDefault();const button=$("loginSubmit"),original=button.innerHTML;button.disabled=true;button.classList.add("is-loading");button.innerHTML="Authenticating…";$("loginError").textContent="";const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),15000);try{await api("/api/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({credential:$("credential").value}),signal:controller.signal});const sessionResponse=await fetch("/api/session",{credentials:"same-origin",cache:"no-store",signal:controller.signal});if(!sessionResponse.ok){const stage=sessionResponse.headers.get("x-filbot-auth-result");if(stage==="missing_cookie")throw new Error("The password was accepted, but the browser did not send the session cookie back. Check Firefox cookie protections for this Railway site.");if(stage==="invalid_cookie")throw new Error("The password was accepted, but this Railway instance rejected the session cookie. Confirm every running replica has the same FILBOT_WEB_DASHBOARD_PASSWORD and the latest deployment.");throw new Error("The password was accepted, but the dashboard session could not be verified (HTTP "+sessionResponse.status+"). Check the Railway logs.");}const session=await sessionResponse.json();if(session.ok!==true)throw new Error("The dashboard session could not be verified. Reload the page and try again.");$("credential").value="";location.reload()}catch(err){$("loginError").textContent=err.name==="AbortError"?"Dashboard login timed out. Check the dashboard service logs.":err.message;$("credential").select()}finally{clearTimeout(timeout);button.disabled=false;button.classList.remove("is-loading");button.innerHTML=original}};
$("logout").onclick=async()=>{try{await api("/api/logout",{method:"POST"})}catch(_){}showLogin()};
document.querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>{if($("botDialog").contains(b))$("botDialog").classList.add("hidden");view(b.dataset.view)});document.querySelectorAll("[data-jump]").forEach(b=>b.onclick=()=>view(b.dataset.jump));

let dashboardSettingsCache=null;let dashboardSettingsLoadPromise=null;
function tokenizeSettingsFlags(input){
 const args=[];let token="";let quote="";let escaped=false;let active=false;
 for(const char of String(input||"")){
  if(escaped){token+=char;escaped=false;active=true;continue;}
  if(char==="\\"&&quote){escaped=true;continue;}
  if(quote){if(char===quote)quote="";else token+=char;active=true;continue;}
  if(char==="\""||char==="'"){quote=char;active=true;continue;}
  if(/\s/u.test(char)){if(active){args.push(token);token="";active=false}continue;}
  token+=char;active=true;
 }
 if(active)args.push(token);
 return args;
}
function parseSettingsAgentFlags(raw){
 const args=tokenizeSettingsFlags(raw);
 const valueFlags={"--profile":"settingsDefaultProfile","--agent":"settingsAgentMode","--goal":"settingsGoal","--profile-dir":"settingsProfileDir","--chat-mode":"settingsChatMode","--social-mode":"settingsSocialMode","--chat-cooldown":"settingsChatCooldown","--chat-max-requests-per-minute":"settingsChatMaxRequestsPerMinute","--chat-max-concurrent-requests":"settingsChatMaxConcurrentRequests","--chat-send-interval":"settingsChatSendInterval","--schedule-online-time":"settingsScheduleOnlineTime","--schedule-offline-time":"settingsScheduleOfflineTime","--schedule-timezone":"settingsScheduleTimezone","--social-identity-policy":"settingsSocialIdentityPolicy","--chat-control-users":"settingsChatControlUsers","--memory-shutdown-timeout":"settingsMemoryShutdownTimeout","--social-memory-dir":"settingsSocialMemoryDir","--ai-provider":"settingsAiProvider","--ai-model":"settingsAiModel","--ai-base-url":"settingsAiBaseUrl","--ai-api-key-env":"settingsAiApiKeyEnv","--ai-secondary-provider":"settingsAiSecondaryProvider","--ai-secondary-model":"settingsAiSecondaryModel","--ai-secondary-base-url":"settingsAiSecondaryBaseUrl","--ai-secondary-api-key-env":"settingsAiSecondaryApiKeyEnv","--ai-endpoints":"settingsAiEndpoints","--ai-profile-analysis-endpoint":"settingsAiProfileAnalysisEndpoint","--ai-timeout":"settingsAiTimeout","--ai-queue-timeout":"settingsAiQueueTimeout","--ai-turn-timeout":"settingsAiTurnTimeout","--ai-reasoning-effort":"settingsAiReasoningEffort","--ai-max-queued":"settingsAiMaxQueued","--ai-max-active":"settingsAiMaxActive","--ai-max-per-model":"settingsAiMaxPerModel","--ai-max-per-category":"settingsAiMaxPerCategory","--ai-chat-max-output-tokens":"settingsAiChatMaxOutputTokens","--ai-tool-max-output-tokens":"settingsAiToolMaxOutputTokens","--ai-model-limits":"settingsAiModelLimits","--ai-rate-limits":"settingsAiRateLimits","--ai-budget-mode":"settingsAiBudgetMode","--ai-usage-dir":"settingsAiUsageDir","--decision-interval":"settingsDecisionInterval"};
 const booleanFlags={"--owner-only":"settingsOwnerOnly","--allow-world-changes":"settingsAllowWorldChanges","--allow-creative-follow-flight":"settingsAllowCreativeFollowFlight"};
 const values={};for(const id of Object.values(booleanFlags))values[id]=false;
 const extras=[];
 for(let index=0;index<args.length;index++){
  const flag=args[index];
  if(Object.prototype.hasOwnProperty.call(booleanFlags,flag)){values[booleanFlags[flag]]=true;continue;}
  if(Object.prototype.hasOwnProperty.call(valueFlags,flag)){
   const value=args[index+1];if(typeof value==="string"&&value&&!value.startsWith("--")){values[valueFlags[flag]]=value;index+=1}else extras.push(flag);
   continue;
  }
  extras.push(flag);
  if(index+1<args.length&&!args[index+1].startsWith("--"))extras.push(args[++index]);
 }
 return {values,extras:extras.join(" ")};
}
function quoteSettingsFlagValue(value){
 const text=String(value);
 return /^[A-Za-z0-9_./:=,+-]+$/u.test(text)?text:'"'+text.replace(/\\/gu,"\\\\").replace(/"/gu,'\\"')+'"';
}
function composeSettingsAgentFlags(){
 const parts=[];
 const valueFlags=[["settingsDefaultProfile","--profile"],["settingsAgentMode","--agent"],["settingsGoal","--goal"],["settingsProfileDir","--profile-dir"],["settingsChatMode","--chat-mode"],["settingsSocialMode","--social-mode"],["settingsChatCooldown","--chat-cooldown"],["settingsChatMaxRequestsPerMinute","--chat-max-requests-per-minute"],["settingsChatMaxConcurrentRequests","--chat-max-concurrent-requests"],["settingsChatSendInterval","--chat-send-interval"],["settingsScheduleOnlineTime","--schedule-online-time"],["settingsScheduleOfflineTime","--schedule-offline-time"],["settingsScheduleTimezone","--schedule-timezone"],["settingsSocialIdentityPolicy","--social-identity-policy"],["settingsChatControlUsers","--chat-control-users"],["settingsMemoryShutdownTimeout","--memory-shutdown-timeout"],["settingsSocialMemoryDir","--social-memory-dir"],["settingsAiProvider","--ai-provider"],["settingsAiModel","--ai-model"],["settingsAiBaseUrl","--ai-base-url"],["settingsAiApiKeyEnv","--ai-api-key-env"],["settingsAiSecondaryProvider","--ai-secondary-provider"],["settingsAiSecondaryModel","--ai-secondary-model"],["settingsAiSecondaryBaseUrl","--ai-secondary-base-url"],["settingsAiSecondaryApiKeyEnv","--ai-secondary-api-key-env"],["settingsAiEndpoints","--ai-endpoints"],["settingsAiProfileAnalysisEndpoint","--ai-profile-analysis-endpoint"],["settingsAiTimeout","--ai-timeout"],["settingsAiQueueTimeout","--ai-queue-timeout"],["settingsAiTurnTimeout","--ai-turn-timeout"],["settingsAiReasoningEffort","--ai-reasoning-effort"],["settingsAiMaxQueued","--ai-max-queued"],["settingsAiMaxActive","--ai-max-active"],["settingsAiMaxPerModel","--ai-max-per-model"],["settingsAiMaxPerCategory","--ai-max-per-category"],["settingsAiChatMaxOutputTokens","--ai-chat-max-output-tokens"],["settingsAiToolMaxOutputTokens","--ai-tool-max-output-tokens"],["settingsAiModelLimits","--ai-model-limits"],["settingsAiRateLimits","--ai-rate-limits"],["settingsAiBudgetMode","--ai-budget-mode"],["settingsAiUsageDir","--ai-usage-dir"],["settingsDecisionInterval","--decision-interval"]];
 for(const [id,flag] of valueFlags){const value=$(id).value.trim();if(value){parts.push(flag,quoteSettingsFlagValue(value));}}
 for(const [id,flag] of [["settingsOwnerOnly","--owner-only"],["settingsAllowWorldChanges","--allow-world-changes"],["settingsAllowCreativeFollowFlight","--allow-creative-follow-flight"]])if($(id).checked)parts.push(flag);
 const extras=$("settingsAgentFlags").value.trim();if(extras)parts.push(extras);
 return parts.join(" ");
}
async function loadDashboardSettings(){
 try{
  const data=await(await api("/api/dashboard-settings")).json();const value=data.settings||{};dashboardSettingsCache=value;
  $("settingsAllowedServers").value=Array.isArray(value.allowedServers)?value.allowedServers.join("\n"):"";
  $("settingsDefaultVersion").value=value.defaults?.version||"1.20.4";
  $("settingsAutoAuth").value=String(value.defaults?.autoAuthAttempts??0);
  $("settingsForceAuth").value=value.defaults?.forceAuthMode||"";
  const parsed=parseSettingsAgentFlags(value.defaults?.agentFlags||"");
  for(const [id,fieldValue] of Object.entries(parsed.values)){if($(id)){if($(id).type==="checkbox")$(id).checked=fieldValue===true;else $(id).value=String(fieldValue??"");}}
  $("settingsAgentFlags").value=parsed.extras;
  $("dashboardSettingsStatus").textContent="Loaded";
 }catch(error){$("dashboardSettingsStatus").textContent=error.message}
}
$("dashboardSettingsForm").onsubmit=async event=>{
 event.preventDefault();const button=$("saveDashboardSettings"),original=button.textContent;button.disabled=true;button.classList.add("is-loading");button.textContent="Saving…";$("dashboardSettingsStatus").textContent="Saving…";
 try{
  const body={allowedServers:$("settingsAllowedServers").value.split(/\r?\n/u).map(x=>x.trim()).filter(Boolean),defaults:{version:$("settingsDefaultVersion").value.trim(),autoAuthAttempts:Number($("settingsAutoAuth").value),forceAuthMode:$("settingsForceAuth").value,agentFlags:composeSettingsAgentFlags()}};
  const response=await api("/api/dashboard-settings",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Unable to save dashboard settings");
  dashboardSettingsCache=data.settings||body;$("settingsAgentFlags").value=parseSettingsAgentFlags(dashboardSettingsCache.defaults?.agentFlags||"").extras;
  $("dashboardSettingsStatus").textContent="Saved";toast("Dashboard settings saved");
 }catch(error){$("dashboardSettingsStatus").textContent=error.message;toast(error.message)}finally{button.disabled=false;button.classList.remove("is-loading");button.textContent=original}
};
function loadDashboardSettingsDefaults(){
 if(dashboardSettingsCache)return Promise.resolve(dashboardSettingsCache);
 if(dashboardSettingsLoadPromise)return dashboardSettingsLoadPromise;
 dashboardSettingsLoadPromise=(async()=>{try{const response=await api("/api/dashboard-settings");const data=await response.json();dashboardSettingsCache=data.settings||null;return dashboardSettingsCache}catch(_){return null}})().finally(()=>{dashboardSettingsLoadPromise=null});
 return dashboardSettingsLoadPromise;
}
function applyBotDefaults(){
 const defaults=dashboardSettingsCache?.defaults;if(!defaults)return;
 $("botVersion").value=defaults.version||"1.20.4";$("botAutoAuth").value=String(defaults.autoAuthAttempts??0);
 $("botForceAuth").value=defaults.forceAuthMode||"";parseBotAgentFlags(defaults.agentFlags||"");
}
function loadBots(){
 if(botListLoadPromise)return botListLoadPromise;
 botListLoadPromise=(async()=>{
  try{
   const data=await(await api("/api/bots")).json();
   const nextBots=Array.isArray(data.bots)?data.bots:[];
   const nextSnapshot=JSON.stringify(nextBots);
   const changed=nextSnapshot!==botSessionsSnapshot;
   botSessions=nextBots;botSessionsSnapshot=nextSnapshot;botListLastRefresh=Date.now();
   if(!botSessions.some(bot=>bot.id===activeBotId)){const firstBot=botSessions.find(bot=>!bot.primary);activeBotId=firstBot?firstBot.id:"primary";}
   if(changed){
    if(data.rendered&&typeof data.rendered.workspaceHtml==="string"&&typeof data.rendered.overviewHtml==="string"){
     $("botWorkspaceList").innerHTML=data.rendered.workspaceHtml;
     $("overviewBotList").innerHTML=data.rendered.overviewHtml;
     $("botsHeaderCount").textContent=String(botSessions.length);
     $("overviewBotCount").textContent=String(botSessions.length);
     const counts=data.counts||{};
     for(const [id,key] of [["fleetTotal","total"],["fleetConnected","connected"],["fleetConnecting","connecting"],["fleetOffline","offline"]])$(id).textContent=String(counts[key]??0);
    }else{renderBotSessions();renderOverviewFleet();}
    renderPacketPoolWorkers();
   }
  }catch(error){if(!String(error.message).includes("Session expired"))toast(error.message)}
 })().finally(()=>{botListLoadPromise=null});
 return botListLoadPromise;
}
function syncPacketPoolSelection(){
 const count=$("packetPoolWorkers").selectedOptions.length;
 const floors=[
  ["packetPoolPps",Math.max(2,count)],
  ["packetPoolBps",Math.max(256,count*128)],
  ["packetPoolPackets",Math.max(2,count)],
  ["packetPoolBytes",Math.max(2048,count*1024)]
 ];
 for(const [id,floor] of floors){
  const input=$(id);input.min=String(floor);
  if(count>0&&Number(input.value)<floor)input.value=String(floor);
 }
 $("packetPoolSelectionNote").textContent=count+" selected · choose 2–4 sessions on the same explicitly trusted host and port";
 $("packetPoolStart").disabled=count<2||count>4;
}
function renderPacketPoolWorkers(){
 const select=$("packetPoolWorkers");if(!select)return;
 const previous=new Set(Array.from(select.selectedOptions||[]).map(option=>option.value));
 select.replaceChildren();
 const candidates=botSessions.filter(bot=>
  !bot.primary||(bot.config&&bot.config.host&&Number.isInteger(Number(bot.config.port)))
 );
 candidates.sort((a,b)=>Number(Boolean(b.connected))-Number(Boolean(a.connected)));
 for(const bot of candidates){
  const option=document.createElement("option");option.value=bot.id;
  const role=bot.primary?"PRIMARY · ":"";
  const connection=bot.connected?"CONNECTED":String(bot.state||"offline").toUpperCase();
  option.textContent=role+(bot.username||bot.id)+" · "+(bot.server||"unknown server")+" · "+connection;
  option.selected=previous.has(bot.id);
  select.append(option);
 }
 if(previous.size===0){
  Array.from(select.options).filter(option=>!option.disabled).slice(0,2)
   .forEach(option=>{option.selected=true});
 }
 syncPacketPoolSelection();
}
$("packetPoolWorkers").addEventListener("change",syncPacketPoolSelection);
function getBotVisualState(bot){
 const status=bot&&bot.status&&typeof bot.status==="object"?bot.status:{};
 if((bot&&bot.connected===true)||status.connected===true)return "connected";
 const state=String((bot&&bot.state)||status.state||"").toLowerCase();
 const reconnect=status.reconnect&&typeof status.reconnect==="object"?status.reconnect:{};
 const remainingMs=reconnect.remainingMs;
 if(state==="waiting"||(state==="reconnecting"&&typeof remainingMs==="number"&&Number.isFinite(remainingMs)&&remainingMs>=0))return "waiting";
 if(["starting","connecting","reconnecting","stopping","retrying"].includes(state))return "connecting";
 return "offline";
}
function getBotStateLabel(state){
 return state==="connected"?"CONNECTED":state==="waiting"?"WAITING TO RETRY":state==="connecting"?"CONNECTING":"OFFLINE";
}
async function refreshOverviewProxyStats(force=false){
  const card=$("overviewProxyCard");
  if(!card)return;
  const allowed=!isSectionDisabled("proxy-pool");
  card.classList.toggle("hidden",!allowed);
  if(!allowed||currentView!=="overview"||overviewProxyLoading)return;
  if(!force&&Date.now()-overviewProxyLastRefresh<5000)return;
  overviewProxyLoading=true;
  try{
   const response=await api("/api/proxy-pool/progress");
   const payload=await response.json();
   const progress=payload.progress||{},counts=progress.counts||{};
   $("overviewProxyReceived").textContent=String(counts.received??counts.total??0);
   $("overviewProxyMain").textContent=String(counts.active||0);
   $("overviewProxyWaiting").textContent=String(counts.reserve||0);
   $("overviewProxyRemoved").textContent=String(counts.removed||0);
   $("overviewProxyTracked").textContent="Currently tracked: "+String(counts.total||0);
   $("overviewProxyUpdated").textContent=progress.updatedAt
    ?"Updated "+new Date(progress.updatedAt).toLocaleTimeString()
    :"No saved pool state yet";
   const status=$("overviewProxyState");
   if(progress.autoSetup&&progress.autoSetup.enabled){
    status.textContent="AUTO MONITORING";status.className="overview-proxy-state monitoring";
   }else if(Number(counts.received??counts.total)>0){
    status.textContent=progress.running?"ASSIGNMENTS ACTIVE":"POOL READY";
    status.className="overview-proxy-state ready";
   }else{
    status.textContent="POOL EMPTY";status.className="overview-proxy-state empty";
   }
   overviewProxyLastRefresh=Date.now();
  }catch(error){
   if(!String(error.message).includes("Session expired")){
    $("overviewProxyState").textContent="STATUS UNAVAILABLE";
    $("overviewProxyState").className="overview-proxy-state empty";
    $("overviewProxyUpdated").textContent=error.message;
   }
  }finally{overviewProxyLoading=false}
}
function renderOverviewFleet(){
 const list=$("overviewBotList");if(!list)return;
 const counts={connected:0,connecting:0,offline:0};
 for(const bot of botSessions){const state=getBotVisualState(bot);counts[state==="waiting"?"connecting":state]+=1;}
 $("fleetTotal").textContent=String(botSessions.length);
 $("fleetConnected").textContent=String(counts.connected);
 $("fleetConnecting").textContent=String(counts.connecting);
 $("fleetOffline").textContent=String(counts.offline);
 $("overviewBotCount").textContent=String(botSessions.length);
 list.replaceChildren();
 if(!botSessions.length){const empty=document.createElement("div");empty.className="feed-empty";empty.textContent="No bot sessions configured yet.";list.append(empty);return}
 for(const bot of botSessions){
  const state=getBotVisualState(bot);
  const button=document.createElement("button");button.type="button";
  button.className="overview-bot-card "+state+(bot.id===activeBotId?" active":"");
  const dot=document.createElement("i");dot.className="bot-dot "+state;
  const copy=document.createElement("span");copy.className="overview-bot-copy";
  const name=document.createElement("span");name.className="overview-bot-name";name.textContent=(bot.primary?"PRIMARY · ":"")+(bot.username||bot.id);
  const server=document.createElement("span");server.className="overview-bot-server";server.textContent=bot.server||"Server unavailable";
  const badge=document.createElement("span");badge.className="overview-bot-state";badge.textContent=getBotStateLabel(state);
  copy.append(name,server);button.append(dot,copy,badge);
  button.title="Switch workspace to "+(bot.username||bot.id)+" · "+(bot.server||"");
  button.onclick=()=>focusBotFromOverview(bot.id);
  list.append(button);
 }
}
function renderBotSessions(){
 const box=$("botWorkspaceList");if(!box)return;box.replaceChildren();
 const headerCount=$("botsHeaderCount");if(headerCount)headerCount.textContent=String(botSessions.length);
 for(const bot of botSessions){
  const state=getBotVisualState(bot);
  const card=document.createElement("article");card.className="bot-workspace-item"+(bot.id===activeBotId?" active":"");
  const select=document.createElement("button");select.type="button";select.className="bot-workspace-select";
  const dot=document.createElement("i");dot.className="bot-dot "+state;
  const meta=document.createElement("span");meta.className="bot-workspace-meta";
  const label=document.createElement("span");label.className="bot-workspace-name";label.textContent=bot.username||"Bot";
  const server=document.createElement("span");server.className="bot-workspace-server";server.textContent=bot.server||"Server unavailable";
  const status=document.createElement("span");status.className="bot-workspace-state";status.textContent=getBotStateLabel(state);
  meta.append(label,server,status);select.append(dot,meta);
  select.title=(bot.username||"Bot")+" @ "+(bot.server||"")+" · "+getBotStateLabel(state);select.onclick=()=>selectBot(bot.id);
  card.append(select);
  if(!bot.primary){const remove=document.createElement("button");remove.type="button";remove.className="bot-remove";remove.textContent="×";remove.title="Stop and remove this bot";remove.onclick=()=>removeBot(bot.id,remove);card.append(remove)}
  box.append(card);
 }
 if(!botSessions.length){const empty=document.createElement("div");empty.className="feed-empty";empty.textContent="No bot sessions configured yet.";box.append(empty)}
}
$("botWorkspaceList").addEventListener("click",event=>{
 const remove=event.target.closest("[data-bot-remove]");
 if(remove){removeBot(remove.dataset.botRemove,remove);return}
 const select=event.target.closest("[data-bot-select]");
 if(select)selectBot(select.dataset.botSelect);
});
$("overviewBotList").addEventListener("click",event=>{
 const select=event.target.closest("[data-overview-bot]");
 if(select)focusBotFromOverview(select.dataset.overviewBot);
});
async function focusBotFromOverview(id){
 if(!botSessions.some(bot=>bot.id===id))return;
 activeBotId=id;
 renderBotSessions();renderOverviewFleet();
 await refreshCurrent();
 if(currentView==="packets")await loadPacketStatus();
 await openBotEditor(id);
}
async function selectBot(id){
 if(!botSessions.some(bot=>bot.id===id))return;
 activeBotId=id;
 renderBotSessions();await refreshCurrent();
 if(currentView==="packets")loadPacketStatus();
 await openBotEditor(id);
}
async function removeBot(id,button){
 if(!confirm("Stop and remove this bot session?"))return;
 const original=button?button.textContent:"×";
 if(button){button.disabled=true;button.classList.add("is-loading");button.textContent="Stopping…"}
 try{await api("/api/bots/"+encodeURIComponent(id),{method:"DELETE"});if(activeBotId===id)activeBotId="primary";await loadBots();await refreshCurrent();toast("Bot session removed")}
 catch(error){toast(error.message)}
 finally{if(button&&button.isConnected){button.disabled=false;button.classList.remove("is-loading");button.textContent=original}}
}
let botFormMode="view";let botFormInitialSnapshot="";let botFormInitialData=null;
function parseBotAgentFlags(raw){
 const parsed=parseSettingsAgentFlags(raw);
 const map={settingsDefaultProfile:"botProfile",settingsAgentMode:"botAgent",settingsChatMode:"botChatMode",settingsSocialMode:"botSocialMode",settingsAiModel:"botAiModel",settingsAiBaseUrl:"botAiBaseUrl",settingsAiTimeout:"botAiTimeout",settingsOwnerOnly:"botOwnerOnly",settingsAllowWorldChanges:"botAllowWorldChanges"};
 for(const [source,target] of Object.entries(map)){const field=$(target);if(!field)continue;const value=parsed.values[source];if(field.type==="checkbox")field.checked=value===true;else field.value=String(value??"");}
 $("botAgentFlags").value=parsed.extras;
}
function composeBotAgentFlags(){
 const parts=[];
 const fields=[["botProfile","--profile"],["botAgent","--agent"],["botChatMode","--chat-mode"],["botSocialMode","--social-mode"],["botAiModel","--ai-model"],["botAiBaseUrl","--ai-base-url"],["botAiTimeout","--ai-timeout"]];
 for(const [id,flag] of fields){const value=$(id).value.trim();if(value)parts.push(flag,quoteSettingsFlagValue(value));}
 for(const [id,flag] of [["botOwnerOnly","--owner-only"],["botAllowWorldChanges","--allow-world-changes"]])if($(id).checked)parts.push(flag);
 const extras=$("botAgentFlags").value.trim();if(extras)parts.push(extras);
 return parts.join(" ");
}
function botFormData(){
 const workerProxy1=$("botProxyWorker1").value.trim(),workerProxy2=$("botProxyWorker2").value.trim();const proxyUrls=workerProxy2?[workerProxy1,workerProxy2]:(workerProxy1?[workerProxy1]:[]);return {host:$("botHost").value.trim(),port:Number($("botPort").value),username:$("botUsername").value.trim(),version:$("botVersion").value.trim(),autoAuthAttempts:Number($("botAutoAuth").value),forceAuthMode:$("botForceAuth").value,agentFlags:composeBotAgentFlags(),proxyUrl:workerProxy1,proxyUrls};
}
function botFormSnapshot(){return JSON.stringify(botFormData())}
function restoreBotFormData(data){if(!data)return;for(const [id,value] of Object.entries({botHost:data.host,botPort:data.port,botUsername:data.username,botVersion:data.version,botAutoAuth:data.autoAuthAttempts,botForceAuth:data.forceAuthMode,botAgentFlags:data.agentFlags}))$(id).value=String(value??"");const proxyUrls=Array.isArray(data.proxyUrls)?data.proxyUrls:(data.proxyUrl?[data.proxyUrl]:[]);$("botProxyWorker1").value=String(proxyUrls[0]||"");$("botProxyWorker2").value=String(proxyUrls[1]||"");parseBotAgentFlags(data.agentFlags||"")}
function updateBotFormDirty(){
 const button=$("createBotSubmit");if(!button)return;
 if(botFormMode==="create"){button.textContent="Create bot & connect";button.disabled=false;return}
 const dirty=botFormSnapshot()!==botFormInitialSnapshot;
 button.textContent="Save changes & restart";button.disabled=!dirty;
 $("botFormStatus").textContent=dirty?"Unsaved changes":"No changes";
}
function setBotFormMode(mode){
 botFormMode=mode;const drawer=$("botDialog").querySelector(".bot-drawer");
 drawer.classList.toggle("is-creating",mode==="create");drawer.classList.toggle("is-editing",mode==="edit");
 $("botForm").classList.toggle("hidden",mode==="view");
 $("botDrawerActions").classList.toggle("hidden",mode!=="view");
 $("botPrimaryNotice").classList.toggle("hidden",mode!=="view"||activeBotId!=="primary");
 if(mode==="view"){$("createBotSubmit").disabled=false;$("botFormStatus").textContent="";}
}
function closeBotDrawer(){
 editingBotId=null;$("botProxyWorker1").value="";$("botProxyWorker2").value="";setBotFormMode("view");
 $("botDialog").classList.add("hidden");$("botDialog").querySelector(".bot-drawer").classList.remove("is-creating","is-editing");
}
function parseBotServerEndpoint(server,fallbackPort){
 const value=String(server||"").trim();
 if(value.startsWith("[")){
  const end=value.indexOf("]");
  if(end>0){const host=value.slice(1,end);const suffix=value.slice(end+1);const rawPort=suffix.startsWith(":")?suffix.slice(1):"";const port=/^[0-9]{1,5}$/u.test(rawPort)?Number(rawPort):fallbackPort;return {host,port};}
 }
 const match=value.match(/^([^:]+):([0-9]{1,5})$/u);
 if(match)return {host:match[1],port:Number(match[2])};
 return {host:value,port:fallbackPort};
}
async function openBotEditor(id){
 const bot=botSessions.find(item=>item.id===id);if(!bot)return;
 const button=$("createBotSubmit");
 button.disabled=false;button.classList.remove("is-loading");button.textContent="Save changes & restart";
 $("botFormStatus").textContent="";$("botFormStatus").classList.remove("danger");
 $("cancelBotDialog").disabled=false;$("closeBotDialog").disabled=false;
 const primary=bot.primary===true;const config=bot.config||{};const proxyUrls=Array.isArray(config.proxyUrls)?config.proxyUrls:(config.proxyUrl?[config.proxyUrl]:[]);editingBotId=primary?null:id;
 $("botDialogTitle").textContent=(bot.username||"Bot")+(primary?" · Primary":"");
 $("botDialogDescription").textContent=bot.server||"Server endpoint unavailable";
 $("botDrawerKicker").textContent=primary?"PRIMARY SESSION":"BOT WORKSPACE";
 const summary=$("botDrawerSummary");summary.replaceChildren();
 const state=String(bot.state||"unknown").toLowerCase();const status=bot.connected?"connected":/connect|start|wait|queue|retry/u.test(state)?"connecting":"offline";
 const statusText=bot.connected?"CONNECTED":/wait|queue/u.test(state)?"WAITING":status==="connecting"?"CONNECTING":"DISCONNECTED";
 summary.className="bot-drawer-summary bot-status-"+status;
 const statusLine=document.createElement("div");statusLine.className="bot-summary-status";statusLine.textContent=statusText;summary.append(statusLine);
 const workerRuntime=bot.status?.reconnectWorkers||{};const values=[["Server",bot.server||"—"],["Username",bot.username||"—"],["Version",config.version||"—"],["Worker 1 proxy",proxyUrls[0]||"Direct connection"],["Worker 2 proxy",proxyUrls[1]||"Not configured"],["Current worker",workerRuntime.activeWorker||"—"],["Next worker",workerRuntime.nextWorker||"—"],["Uptime",bot.status?.uptime||"—"],["Runtime state",bot.state||"Unknown"]];
 for(const [labelText,valueText] of values){const card=document.createElement("div");card.className="bot-summary-item";const label=document.createElement("div");label.className="bot-summary-label";label.textContent=labelText;const value=document.createElement("div");value.className="bot-summary-value";value.textContent=String(valueText);card.append(label,value);summary.append(card);}
 $("botForm").reset();
 const endpoint=parseBotServerEndpoint(config.host||bot.server,Number(config.port)||0);
 $("botHost").value=String(endpoint.host||"");
 $("botPort").value=String(Number(config.port)||endpoint.port||25565);$("botUsername").value=bot.username||"";
 $("botVersion").value=config.version||"1.20.4";$("botAutoAuth").value=String(config.autoAuthAttempts??0);
 $("botForceAuth").value=config.forceAuthMode||"";$("botProxyWorker1").value=String(proxyUrls[0]||"");$("botProxyWorker2").value=String(proxyUrls[1]||"");
 parseBotAgentFlags(Array.isArray(config.agentFlags)?config.agentFlags.join(" "):String(config.agentFlags||""));
 $("botForm").classList.add("hidden");$("botPrimaryNotice").classList.toggle("hidden",!primary);
 $("botDrawerEdit").classList.toggle("hidden",primary);
 $("botDialog").querySelector(".bot-drawer").classList.remove("is-creating","is-editing");
 setBotFormMode("view");botFormInitialData=botFormData();botFormInitialSnapshot=JSON.stringify(botFormInitialData);
 $("botDialog").classList.remove("hidden");
}
$("botDrawerEdit").onclick=()=>{
 if(!editingBotId)return;
 const button=$("createBotSubmit");
 button.disabled=false;button.classList.remove("is-loading");button.textContent="Save changes & restart";
 $("botFormStatus").textContent="";$("botFormStatus").classList.remove("danger");
 for(const id of ["botHost","botPort","botUsername","botVersion","botAutoAuth"])$(id).removeAttribute("aria-invalid");
 $("cancelBotDialog").disabled=false;$("closeBotDialog").disabled=false;
 setBotFormMode("edit");botFormInitialData=botFormData();botFormInitialSnapshot=JSON.stringify(botFormInitialData);updateBotFormDirty();$("botHost").focus();
};
$("botDrawerOkay").onclick=closeBotDrawer;
$("addBotButton").onclick=()=>{
 if(botSubmitInFlight)return;
 editingBotId=null;$("botProxyWorker1").value="";$("botProxyWorker2").value="";$("botDialogTitle").textContent="Create a bot";$("botDialogDescription").textContent="Configure a new isolated Minecraft session.";
 $("botDrawerKicker").textContent="NEW BOT WORKSPACE";$("botForm").reset();$("botPort").value="25565";$("botVersion").value="1.20.4";$("botAutoAuth").value="0";
 $("botFormStatus").textContent="";$("botFormStatus").classList.remove("danger");
 for(const id of ["botHost","botPort","botUsername","botVersion","botAutoAuth"])$(id).removeAttribute("aria-invalid");
 $("cancelBotDialog").disabled=false;$("closeBotDialog").disabled=false;
 parseBotAgentFlags("");$("botPrimaryNotice").classList.add("hidden");$("botDrawerSummary").replaceChildren();$("botDrawerEdit").classList.add("hidden");
 if(dashboardSettingsCache)applyBotDefaults();
 setBotFormMode("create");$("createBotSubmit").textContent="Create bot & connect";$("createBotSubmit").disabled=false;$("createBotSubmit").classList.remove("is-loading");
 $("botDialog").classList.remove("hidden");$("botHost").focus();
 if(!dashboardSettingsCache){const untouched=botFormSnapshot();loadDashboardSettingsDefaults().then(()=>{if(botFormMode==="create"&&botFormSnapshot()===untouched)applyBotDefaults()})}
};
$("cancelBotDialog").onclick=()=>{if(botFormMode==="edit"){restoreBotFormData(botFormInitialData);setBotFormMode("view");botFormInitialSnapshot=botFormSnapshot()}else closeBotDrawer()};
$("closeBotDialog").onclick=closeBotDrawer;
$("botDialog").addEventListener("click",event=>{if(event.target===$("botDialog"))closeBotDrawer()});
$("botForm").addEventListener("input",event=>{if(event.target&&event.target.matches("input,select"))event.target.removeAttribute("aria-invalid");$("botFormStatus").textContent="";$("botFormStatus").classList.remove("danger");if(botFormMode==="edit")updateBotFormDirty()});
$("botForm").addEventListener("change",event=>{if(event.target&&event.target.matches("input,select"))event.target.removeAttribute("aria-invalid");$("botFormStatus").textContent="";$("botFormStatus").classList.remove("danger");if(botFormMode==="edit")updateBotFormDirty()});
let botSubmitInFlight=false;
function validateBotFormData(data){
 if($("botProxyWorker2").value.trim()&&!$("botProxyWorker1").value.trim())return {field:"botProxyWorker1",message:"Enter Worker 1 proxy before configuring Worker 2."};
 if(!data.host)return {field:"botHost",message:"Enter the server host."};
 if(!/^[A-Za-z0-9_]{1,16}$/u.test(data.username))return {field:"botUsername",message:"Enter a Minecraft username (1–16 letters, numbers or underscores)."};
 if(!Number.isInteger(data.port)||data.port<1||data.port>65535)return {field:"botPort",message:"Port must be a whole number between 1 and 65535."};
 if(!/^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/u.test(data.version))return {field:"botVersion",message:"Enter a Minecraft version such as 1.20.4."};
 if(!Number.isInteger(data.autoAuthAttempts)||data.autoAuthAttempts<0||data.autoAuthAttempts>10)return {field:"botAutoAuth",message:"Auto-auth attempts must be between 0 and 10."};
 return null;
}
$("botForm").onsubmit=async event=>{
 event.preventDefault();
 if(botSubmitInFlight)return;
 const updateId=botFormMode==="edit"?editingBotId:null;
 const data=botFormData();
 if(updateId&&botFormSnapshot()===botFormInitialSnapshot){setBotFormMode("view");return}
 const validation=validateBotFormData(data);
 if(validation){
  $("botFormStatus").textContent=validation.message;
  $("botFormStatus").classList.add("danger");
  const field=$(validation.field);field.setAttribute("aria-invalid","true");field.focus();
  return;
 }
 $("botFormStatus").textContent=updateId?"Applying configuration…":"Sending create request…";
 $("botFormStatus").classList.remove("danger");
 for(const id of ["botHost","botPort","botUsername","botVersion","botAutoAuth"])$(id).removeAttribute("aria-invalid");
 const button=$("createBotSubmit");
 const cancel=$("cancelBotDialog"),close=$("closeBotDialog");
 botSubmitInFlight=true;
 button.disabled=true;button.classList.add("is-loading");button.textContent=updateId?"Saving & restarting…":"Creating…";
 cancel.disabled=true;close.disabled=true;
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),20000);
 try{
  const endpoint=updateId?"/api/bots/"+encodeURIComponent(updateId):"/api/bots";
  const response=await api(endpoint,{method:updateId?"PATCH":"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data),signal:controller.signal});
  const result=await response.json();
  if(!result||result.ok!==true||!result.bot||typeof result.bot.id!=="string")throw new Error("The server returned an incomplete bot creation response.");
  activeBotId=result.bot.id;
  closeBotDrawer();
  $("botForm").reset();$("botPort").value="25565";$("botVersion").value="1.20.4";$("botAutoAuth").value="0";
  botListLastRefresh=0;void loadBots();void refreshCurrent();
  toast(updateId?"Bot settings saved; process restarted":"Bot process started");
 }catch(error){
  const message=error&&error.name==="AbortError"
   ?"The server did not respond within 20 seconds. Check the Bot sessions list before retrying to avoid creating a duplicate."
   :String(error&&error.message||"Could not create the bot.");
  $("botFormStatus").textContent=message;$("botFormStatus").classList.add("danger");
  toast(message);
 }finally{
  clearTimeout(timeout);botSubmitInFlight=false;
  cancel.disabled=false;close.disabled=false;
  if(!$("botDialog").classList.contains("hidden")){
   button.disabled=false;button.classList.remove("is-loading");
   button.textContent=botFormMode==="edit"?"Save changes & restart":"Create bot & connect";
   if(botFormMode==="edit")updateBotFormDirty();
  }
 }
};
async function loadProxyPool(resetPage=false){
  try{
   const r=await api("/api/proxy-pool/status");
   const d=await r.json();
   proxyPoolState=d.status||null;
   if(proxyPoolState)renderProxyPool(proxyPoolState);
   if(resetPage)proxyPoolPage=1;
   await loadProxyPoolPage(proxyPoolPage);
  }catch(e){if(!String(e.message).includes("Session expired"))$("proxyPoolError").textContent=e.message}
 }
 async function loadProxyPoolPage(page=proxyPoolPage){
  if(proxyPoolPageLoading)return;
  proxyPoolPageLoading=true;
  try{
   const requested=Math.max(1,Number(page)||1);
   const r=await api("/api/proxy-pool/proxies?page="+requested+"&limit="+proxyPoolPageSize);
   const data=await r.json();
   proxyPoolPage=data.pagination&&data.pagination.page||requested;
   renderProxyInventory(data);
   proxyPoolPageLastRefresh=Date.now();
  }catch(e){if(!String(e.message).includes("Session expired"))$("proxyPoolError").textContent=e.message}
  finally{proxyPoolPageLoading=false}
 }
 async function refreshProxyPoolProgress(){
  if(proxyPoolProgressLoading)return;
  proxyPoolProgressLoading=true;
  try{
   const r=await api("/api/proxy-pool/progress");
   const payload=await r.json();
   const progress=payload.progress||{};
   if(proxyPoolState){
    proxyPoolState={...proxyPoolState,...progress};
    renderProxyPool(proxyPoolState);
   }
   if(Date.now()-proxyPoolPageLastRefresh>=12000)await loadProxyPoolPage(proxyPoolPage);
  }catch(e){if(!String(e.message).includes("Session expired"))$("proxyPoolError").textContent=e.message}
  finally{proxyPoolProgressLoading=false}
 }
 function renderProxyQueue(target,items){
  target.replaceChildren();
  if(!items.length){const empty=document.createElement("div");empty.className="small";empty.textContent="Queue is empty.";target.append(empty);return}
  for(const p of items){
   const row=document.createElement("div");row.className="proxy-queue-item";
   const a=document.createElement("span");a.textContent=p.endpoint;
   const b=document.createElement("span");b.className="proxy-state "+p.state;
   b.textContent=p.state+" · "+(Number.isFinite(p.pingMs)?p.pingMs+" ms":"—");
   row.append(a,b);target.append(row);
  }
 }
 function renderProxyPool(d){
  const s=d.settings||{},t=s.target||{};
  if(document.activeElement!==$("proxyPoolSources"))$("proxyPoolSources").value=(d.sources||[]).join("\n");
  if(document.activeElement!==$("proxyPoolHost"))$("proxyPoolHost").value=t.host||"";
  if(document.activeElement!==$("proxyPoolPort"))$("proxyPoolPort").value=String(t.port||25565);
  if(document.activeElement!==$("proxyPoolVersion"))$("proxyPoolVersion").value=t.version||"1.20.4";
  if(document.activeElement!==$("proxyPoolMaxPing"))$("proxyPoolMaxPing").value=String(s.maxPingMs??1000);
  if(document.activeElement!==$("proxyPoolWorkers"))$("proxyPoolWorkers").value=String(s.workers??1000);
  if(document.activeElement!==$("proxyPoolInterval"))$("proxyPoolInterval").value=String(s.intervalMs??5000);
  if(document.activeElement!==$("proxyPoolFailures"))$("proxyPoolFailures").value=String(s.failureLimit??3);
  if(document.activeElement!==$("proxyPoolTimeout"))$("proxyPoolTimeout").value=String(s.timeoutMs??7000);
  if(document.activeElement!==$("proxyPoolQualitySamples"))$("proxyPoolQualitySamples").value=String(s.qualitySamples??3);
  const c=d.counts||{};
  const b=d.buttons||{};
  $("proxyPoolTotal").textContent=String(c.received??c.total??0);
  $("proxyPoolActive").textContent=String(c.active||0);
  $("proxyPoolReserve").textContent=String(c.reserve||0);
  $("proxyPoolRemoved").textContent=String(c.removed||0);
  $("proxyPoolClearInvalid").textContent="Clear invalid ("+String(c.invalid??c.quarantined??0)+")";
  $("proxyPoolClearInvalid").disabled=!(c.invalid||c.quarantined)||b.test==="running"||b.pull==="running";
  $("proxyPoolClear").disabled=!(c.total>0)||b.test==="running"||b.pull==="running";
  $("proxyPoolGroupCount").textContent=String(c.assignedGroups||0);
  $("proxyPoolProxyCount").textContent=String(c.total||0);
  $("proxyPoolActiveListCount").textContent=String(c.active||0);
  $("proxyPoolReserveListCount").textContent=String(c.reserve||0);
  $("proxyPoolRunning").textContent=d.running?"RUNNING":"STOPPED";
  $("proxyPoolRunning").className="count "+(d.running?"proxy-state healthy":"");
  $("proxyPoolAuto").textContent="Auto Setup: "+(d.autoSetup&&d.autoSetup.enabled?"ON":"OFF");
  $("proxyPoolAuto").classList.toggle("primary",Boolean(d.autoSetup&&d.autoSetup.enabled));
  $("proxyPoolUpdatedAt").textContent=d.updatedAt?new Date(d.updatedAt).toLocaleString():"Not loaded";
  $("proxyPoolError").textContent=d.lastError||"";
  const sourceFiles=Array.isArray(d.sourceFiles)?d.sourceFiles:[];
  $("proxyPoolSaveStatus").textContent=sourceFiles.length+" source file snapshots cached";
  $("proxyPoolPull").disabled=b.pull==="running";
  $("proxyPoolPull").textContent=b.pull==="running"?"Pulling…":b.pull==="complete"?"Pull complete":b.pull==="failed"?"Pull failed":"Pull repositories";
  $("proxyPoolTest").disabled=b.test==="running"||!(c.total>0);
  const progress=d.testProgress||{};
  $("proxyPoolTest").textContent=b.test==="running"?"Testing "+(progress.completed||0)+"/"+(progress.total||c.total||0):b.test==="complete"?"Test complete":b.test==="failed"?"Test failed":"Test all proxies";
  $("proxyPoolTestProgress").textContent=progress.stage==="running"?"Batch "+(progress.batch||0)+"/"+(progress.batches||0)+" · "+(progress.completed||0)+"/"+(progress.total||0)+" tested":progress.stage==="complete"?"Completed "+(progress.completed||0)+" proxies · "+(s.qualitySamples??3)+" status samples each":progress.stage==="interrupted"?"Previous test interrupted at "+(progress.completed||0)+"/"+(progress.total||0):(String(s.qualitySamples??3)+" status samples · jitter-aware ranking");
  const requiredWorkerProxyCount=botSessions.filter(bot=>!bot.primary).length*2;$("proxyPoolStart").disabled=Boolean(d.running)||!(requiredWorkerProxyCount>0&&c.active>=requiredWorkerProxyCount);
  $("proxyPoolStart").textContent=b.start==="running"?"Assigning…":d.running?"Assignments running":b.start==="failed"?"Start failed":"Start assignments";
  $("proxyPoolStop").disabled=!d.running&&!(d.autoSetup&&d.autoSetup.enabled);
  renderProxyQueue($("proxyPoolActiveList"),d.activeQueue||[]);
  renderProxyQueue($("proxyPoolReserveList"),d.reserveQueue||[]);
  const groups=$("proxyPoolGroups");groups.replaceChildren();
  if(!(d.groups||[]).length){const x=document.createElement("div");x.className="small";x.textContent="No assignments yet. Start after successful tests.";groups.append(x)}
  for(const g of d.groups||[]){
   const row=document.createElement("div");row.className="proxy-group";
   const proxyIds=Array.isArray(g.proxyIds)?g.proxyIds:[g.proxyId,null];const title=document.createElement("strong");title.textContent=g.id+" · Worker 1: "+(proxyIds[0]||"Unavailable")+" · Worker 2: "+(proxyIds[1]||"Unavailable");
   const names=document.createElement("div");names.className="muted";names.textContent=(g.usernames||[]).join(", ");
   row.append(title,names);groups.append(row);
  }
 }
 function renderProxyInventory(data){
  const table=$("proxyPoolTable");table.replaceChildren();
  const proxies=Array.isArray(data.items)?data.items:[];
  if(!proxies.length){
   const row=document.createElement("tr");const cell=document.createElement("td");
   cell.colSpan=11;cell.className="small";cell.textContent="No proxy endpoints found. Add sources and Pull.";
   row.append(cell);table.append(row);
  }
  for(const p of proxies){
   const row=document.createElement("tr");
   const vals=[p.endpoint,p.protocol,p.state,Number.isFinite(p.pingMs)?Math.round(p.pingMs)+" ms":"—",Number.isFinite(p.jitterMs)?Math.round(p.jitterMs)+" ms":"—",Number.isFinite(p.lossRate)?p.lossRate.toFixed(0)+"%":"—",Number.isFinite(p.qualityScore)?p.qualityScore+"/100":"—",Number.isFinite(p.connectMs)?Math.round(p.connectMs)+" ms":"—",String(p.consecutiveFailures||0),p.lastCheckedAt?new Date(p.lastCheckedAt).toLocaleTimeString():"—",p.loginProbe&&p.loginProbe.state||"—"];
   vals.forEach((v,i)=>{
    const cell=document.createElement("td");cell.textContent=String(v);
    if(i===2){const state=document.createElement("span");state.className="proxy-state "+p.state;state.textContent=p.state;cell.replaceChildren(state)}
    row.append(cell);
   });
   if(p.lastError)row.title=p.lastError;
   table.append(row);
  }
  const page=data.pagination||{};
  $("proxyPoolPageInfo").textContent=page.total
   ? "Showing "+((page.page-1)*page.limit+1)+"–"+Math.min(page.page*page.limit,page.total)+" of "+page.total+" proxies · page "+page.page+"/"+page.totalPages
   : "No proxies loaded";
  $("proxyPoolPrev").disabled=!page.hasPrevious;
  $("proxyPoolNext").disabled=!page.hasNext;
 }
 $("proxyPoolPrev").onclick=()=>loadProxyPoolPage(proxyPoolPage-1);
 $("proxyPoolNext").onclick=()=>loadProxyPoolPage(proxyPoolPage+1);
async function runProxyPoolRequest(action,body,id){
  const button=id?$(id):null;
  if(button){button.disabled=true;button.classList.add("is-loading")}
  try{
   const r=await api("/api/proxy-pool/"+action,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body||{})});
   const d=await r.json();
   if(d.status){proxyPoolState=d.status;renderProxyPool(d.status)}
   if(d.result&&d.result.tested!==undefined)toast("Proxy test complete · "+d.result.accepted+" accepted · "+d.result.rejected+" rejected · "+d.result.batches+" batches");
   else if(action==="pull")toast("Pulled "+(d.result&&d.result.found||0)+" unique proxies");
   else if(action==="start")toast("Proxy assignments started");
   else if(action==="stop")toast("Proxy assignments released");
   else if(action==="clear"||action==="clear-invalid")toast("Removed "+(d.result&&d.result.removed||0)+" proxy entries");
   return d;
  }catch(e){$("proxyPoolError").textContent=e.message;toast(e.message);throw e}
  finally{
   if(button){button.disabled=false;button.classList.remove("is-loading")}
   await loadProxyPool(action==="pull");
  }
 }
const RECOMMENDED_PROXY_SOURCES=[
 "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
 "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks4.txt",
 "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt",
 "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
 "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks4.txt",
 "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt",
 "https://raw.githubusercontent.com/Dahono-com/free-proxy-list/main/proxies/http.txt",
 "https://raw.githubusercontent.com/Dahono-com/free-proxy-list/main/proxies/socks4.txt",
 "https://raw.githubusercontent.com/Dahono-com/free-proxy-list/main/proxies/socks5.txt",
 "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt",
 "https://raw.githubusercontent.com/proxmint/free-proxy-list/main/proxies/all.txt",
 "https://raw.githubusercontent.com/maximilianfeix/free-proxy-list/main/all.txt",
 "https://raw.githubusercontent.com/hproxy-com/free-proxy-list/main/http.txt",
 "https://raw.githubusercontent.com/hproxy-com/free-proxy-list/main/socks5.txt",
 "https://raw.githubusercontent.com/gproxynet/free-proxy-list/main/http.txt",
 "https://raw.githubusercontent.com/gproxynet/free-proxy-list/main/socks5.txt",
 "https://raw.githubusercontent.com/FusionProxies/free-proxy-list/main/proxies/http.txt",
 "https://raw.githubusercontent.com/FusionProxies/free-proxy-list/main/proxies/socks5.txt"
];
function parseProxySourceTextarea(value){const start=/(?=https:\/\/(?:raw\.githubusercontent\.com|github\.com|gist\.githubusercontent\.com|gitlab\.com)(?:\/|$))/iu;const entries=String(value||"").split(/\r?\n/u).flatMap(line=>line.split(start)).map(line=>line.trim()).filter(Boolean);return [...new Set(entries)]}
$("proxyPoolForm").onsubmit=async e=>{e.preventDefault();if(proxyPoolSaving)return;proxyPoolSaving=true;const button=$("proxyPoolSave"),original=button.textContent;button.disabled=true;button.classList.add("is-loading");button.textContent="Saving…";const body={sources:parseProxySourceTextarea($("proxyPoolSources").value),target:{host:$("proxyPoolHost").value.trim(),port:Number($("proxyPoolPort").value),version:$("proxyPoolVersion").value.trim()},maxPingMs:Number($("proxyPoolMaxPing").value),workers:Number($("proxyPoolWorkers").value),intervalMs:Number($("proxyPoolInterval").value),failureLimit:Number($("proxyPoolFailures").value),timeoutMs:Number($("proxyPoolTimeout").value),qualitySamples:Number($("proxyPoolQualitySamples").value)};try{const r=await api("/api/proxy-pool/config",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});const d=await r.json();proxyPoolState=d.status;renderProxyPool(d.status);$("proxyPoolSaveStatus").textContent="Saved to data/proxy-pool/state.json";toast("Proxy Pool configuration saved")}catch(e){$("proxyPoolSaveStatus").textContent=e.message;toast(e.message)}finally{proxyPoolSaving=false;button.disabled=false;button.classList.remove("is-loading");button.textContent=original}};
$("proxyPoolAddSources").onclick=()=>{const current=parseProxySourceTextarea($("proxyPoolSources").value);const additions=RECOMMENDED_PROXY_SOURCES.filter(source=>!current.includes(source)).slice(0,Math.max(0,20-current.length));const merged=[...current,...additions];$("proxyPoolSources").value=merged.join("\n");const message=additions.length+" recommended source URLs added · "+merged.length+"/20 total · Save configuration to keep them";$("proxyPoolSaveStatus").textContent=message;toast(additions.length?message:"The 20-source limit is already reached")};
$("proxyPoolPull").onclick=()=>runProxyPoolRequest("pull",{},"proxyPoolPull").catch(()=>{});$("proxyPoolTest").onclick=()=>runProxyPoolRequest("test",{},"proxyPoolTest").catch(()=>{});$("proxyPoolStart").onclick=()=>runProxyPoolRequest("start",{},"proxyPoolStart").catch(()=>{});$("proxyPoolStop").onclick=()=>runProxyPoolRequest("stop",{},"proxyPoolStop").catch(()=>{});$("proxyPoolAuto").onclick=async()=>{const enabled=!(proxyPoolState&&proxyPoolState.autoSetup&&proxyPoolState.autoSetup.enabled);await runProxyPoolRequest("auto-setup",{enabled},"proxyPoolAuto").catch(()=>{})};
$("proxyPoolClearInvalid").onclick=()=>{const count=proxyPoolState&&proxyPoolState.counts&&(proxyPoolState.counts.invalid??proxyPoolState.counts.quarantined)||0;if(!count||!confirm("Remove "+count+" failed/quarantined proxies from inventory? Healthy and untested proxies will remain."))return;runProxyPoolRequest("clear-invalid",{},"proxyPoolClearInvalid").catch(()=>{})};
$("proxyPoolClear").onclick=()=>{const count=proxyPoolState&&proxyPoolState.counts&&proxyPoolState.counts.total||0;if(!count||!confirm("Clear all "+count+" proxy entries? This also stops assignments and disables Auto Setup. Saved source URLs will be kept."))return;runProxyPoolRequest("clear",{},"proxyPoolClear").catch(()=>{})};

const PACKET_BYTES_PER_MB=1024*1024;
function packetUnitValueToBytes(inputId,unitId){
 const value=Number($(inputId).value);
 if(!Number.isFinite(value))return NaN;
 return Math.floor($(unitId).value==="mb"?value*PACKET_BYTES_PER_MB:value);
}
function bindPacketUnit(inputId,unitId){
 const input=$(inputId),unit=$(unitId);
 unit.addEventListener("change",()=>{
  const current=Number(input.value);
  if(!Number.isFinite(current))return;
  const converted=unit.value==="mb"
   ?Math.floor(current/PACKET_BYTES_PER_MB)
   :Math.floor(current*PACKET_BYTES_PER_MB);
  input.value=String(converted);
  input.dispatchEvent(new Event("change",{bubbles:true}));
 });
}
bindPacketUnit("packetBytesPerSecond","packetBytesPerSecondUnit");
bindPacketUnit("packetMaxTotalBytes","packetMaxTotalBytesUnit");
async function packetAction(action){
 const button=$("packet"+(action==="send"?"Send":action==="start"?"Start":"Stop"));
 const original=button.textContent;
 packetClientLastError=null;
 const previousPacketFlowIds=new Set(packetLogFlows.map(flow=>flow.id));
 button.disabled=true;button.classList.add("is-loading");
 button.textContent=action==="send"?"Sending…":action==="start"?"Starting…":"Stopping…";
 setPacketStreamBadge(action==="send"?"SENDING":action==="start"?"STARTING":"STOPPING","pending");
 $("packetStatus").textContent=action==="send"
  ?"SENDING · Request submitted to the selected bot. Waiting for protocol and TCP result…"
  :action==="start"
   ?"STARTING · Validating the stream and writing its first packet…"
   :"STOPPING · Sending stop request to the selected bot…";
 try{
  let payload={};
  if(action!=="stop"){
   let packetBody;
   packetBody=packetLoadedPayload!==null?packetLoadedPayload:JSON.parse($("packetPayload").value||"{}");
   payload={stage:$("packetStage").value,name:$("packetName").value.trim(),payload:packetBody,bytesPerSecond:packetUnitValueToBytes("packetBytesPerSecond","packetBytesPerSecondUnit"),packetsPerSecond:Number($("packetPacketsPerSecond").value),durationMs:Number($("packetDurationMs").value),maxTotalPackets:Number($("packetMaxTotalPackets").value),maxTotalBytes:packetUnitValueToBytes("packetMaxTotalBytes","packetMaxTotalBytesUnit"),resumeOnReconnect:action==="start"&&$("packetReconnectMode").value==="resume"};
  }
  const response=await api("/api/packet/"+action,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Packet request failed");
  await loadPacketStatus();
  if(action==="stop"&&data.result&&data.result.wasRunning===false)toast("No active packet stream was running");
  else toast(action==="stop"?"Packet stream stopped":action==="start"?"Packet stream started":"Packet request completed");
 }catch(error){
  await loadPacketStatus();
  const serverRecordedFailure=packetLogFlows.some(flow=>
   !previousPacketFlowIds.has(flow.id) &&
   ["failed","rejected"].includes(String(flow.status||"").toLowerCase())
  );
  if(!serverRecordedFailure)recordPacketClientError(action,error,$("packetName").value.trim());
  setPacketStreamBadge("FAILED","failed");
  $("packetStatus").textContent="REQUEST FAILED · "+String(error&&error.message||error);
  throw error;
 }finally{button.disabled=false;button.classList.remove("is-loading");button.textContent=original;}
}
async function loadPacketCatalog(){
 try{
  const stage=$("packetStage").value;
  const data=await(await api("/api/packet/catalog?stage="+encodeURIComponent(stage))).json();
  const catalog=$("packetCatalog");catalog.replaceChildren();
  const packets=Array.isArray(data.packets)?data.packets:[];packetCatalogEntries=packets;
  for(const packet of packets){
   const option=document.createElement("option");option.value=packet.name;
   const fields=Array.isArray(packet.fields)?packet.fields.map(field=>field.name+(field.optional?"?":"")):[];
   option.label=fields.length?fields.join(", "):"No simple field list";
   catalog.append(option);
  }
  $("packetCatalogStatus").textContent=packets.length+" serverbound packets · "+(data.version||"selected version")+" · "+(data.state||stage);
 }catch(error){$("packetCatalogStatus").textContent=error.message}
}
$("packetStage").onchange=loadPacketCatalog;
const PACKET_GENERATOR_MAX_BYTES=20000000;
const PACKET_JSON_UPLOAD_MAX_BYTES=26*1024*1024;
const PACKET_BODY_PREVIEW_CHARS=5000;
const packetTextEncoder=new TextEncoder();
function packetByteLength(value){
 const text=String(value);let bytes=0;
 for(let i=0;i<text.length;i++){
  const code=text.charCodeAt(i);
  if(code<=0x7f)bytes++;
  else if(code<=0x7ff)bytes+=2;
  else if(code>=0xd800&&code<=0xdbff&&i+1<text.length&&text.charCodeAt(i+1)>=0xdc00&&text.charCodeAt(i+1)<=0xdfff){bytes+=4;i++}
  else bytes+=3;
 }
 return bytes;
}
function inspectPacketUploadJson(value,depth,state){
 state=state||{nodes:0};depth=depth||0;state.nodes++;
 if(state.nodes>512||depth>8)throw new Error("JSON structure exceeds Packet Lab limits (512 nodes, 8 levels)");
 if(value===null||typeof value==="boolean")return;
 if(typeof value==="string"){
  if(packetByteLength(value)>Math.ceil(PACKET_GENERATOR_MAX_BYTES/3)*4)throw new Error("A JSON string exceeds the encoded 20 MB packet limit");
  return;
 }
 if(typeof value==="number"){if(!Number.isFinite(value))throw new Error("JSON numbers must be finite");return}
 if(Array.isArray(value)){
  if(value.length>64)throw new Error("JSON arrays may contain at most 64 items");
  value.forEach(item=>inspectPacketUploadJson(item,depth+1,state));return;
 }
 if(!value||typeof value!=="object"||Object.getPrototypeOf(value)!==Object.prototype)throw new Error("Packet JSON must contain only plain JSON values");
 const entries=Object.entries(value);if(entries.length>64)throw new Error("JSON objects may contain at most 64 fields");
 for(const [key,item] of entries){
  if(!key||key.length>64||["__proto__","prototype","constructor"].includes(key))throw new Error("Invalid JSON field name: "+key);
  if(key==="$bytesBase64"&&typeof item==="string"&&entries.length===1){
   if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(item))throw new Error("Binary fields must contain canonical Base64");
   if(Math.floor(item.length*3/4)>PACKET_GENERATOR_MAX_BYTES)throw new Error("Decoded binary field exceeds 20,000,000 bytes");
  }
  inspectPacketUploadJson(item,depth+1,state);
 }
}
function packetJsonPreview(value,limit=PACKET_BODY_PREVIEW_CHARS){
 let output="",truncated=false;
 const append=part=>{
  if(truncated)return false;
  const room=limit-output.length;
  if(part.length>room){output+=part.slice(0,room);truncated=true;return false}
  output+=part;return true;
 };
 function writeString(value){
  if(!append('"'))return false;
  for(let i=0;i<value.length;i++){
   const code=value.charCodeAt(i);let part;
   if(code===34)part='\\"';
   else if(code===92)part='\\\\';
   else if(code===8)part='\\b';
   else if(code===9)part='\\t';
   else if(code===10)part='\\n';
   else if(code===12)part='\\f';
   else if(code===13)part='\\r';
   else if(code<32)part='\\u'+code.toString(16).padStart(4,'0');
   else if(code>=0xd800&&code<=0xdbff&&i+1<value.length&&value.charCodeAt(i+1)>=0xdc00&&value.charCodeAt(i+1)<=0xdfff){part=value.slice(i,i+2);i++}
   else if(code>=0xd800&&code<=0xdfff)part='\\u'+code.toString(16).padStart(4,'0');
   else part=value[i];
   if(!append(part))return false;
  }
  return append('"');
 }
 function write(item,depth){
  if(output.length>=limit){truncated=true;return false}
  if(item===null)return append('null');
  if(typeof item==='string')return writeString(item);
  if(typeof item==='boolean'||typeof item==='number')return append(JSON.stringify(item));
  if(depth>16)return append('"[depth limit]"');
  if(Array.isArray(item)){
   if(!append('['))return false;
   for(let i=0;i<item.length;i++){
    if(i>0&&!append(','))return false;
    if(!write(item[i],depth+1))return false;
   }
   return append(']');
  }
  if(item&&typeof item==='object'){
   if(!append('{'))return false;
   const keys=Object.keys(item);
   for(let i=0;i<keys.length;i++){
    if(i>0&&!append(','))return false;
    if(!writeString(keys[i])||!append(':')||!write(item[keys[i]],depth+1))return false;
   }
   return append('}');
  }
  return append('null');
 }
 write(value,0);
 return {text:output,truncated};
}
function updatePacketPayloadCounter(message){
 const counter=$("packetPayloadCounter");if(!counter)return;
 const textarea=$("packetPayload");
 counter.textContent=message||textarea.value.length.toLocaleString()+" / "+PACKET_BODY_PREVIEW_CHARS.toLocaleString()+" characters";
}
function setPacketPayloadObject(body,label,estimatedBytes,previewSource){
 const textarea=$("packetPayload");packetLoadedFileName=label||"generated payload";
 const preview=typeof previewSource==="string"
  ?{text:previewSource.slice(0,PACKET_BODY_PREVIEW_CHARS),truncated:previewSource.length>PACKET_BODY_PREVIEW_CHARS}
  :packetJsonPreview(body);
 packetLoadedPayload=preview.truncated?body:null;
 textarea.value=preview.text;textarea.maxLength=PACKET_BODY_PREVIEW_CHARS;textarea.readOnly=preview.truncated;
 textarea.placeholder=preview.truncated
  ?"Preview only · the complete packet body is retained in memory for sending. Clear JSON to replace it."
  :"Paste JSON here (maximum 5,000 editable characters), or upload a JSON file for larger bodies.";
 if(preview.truncated){
  const suffix=Number.isFinite(estimatedBytes)&&estimatedBytes>0?" · "+(estimatedBytes/1024/1024).toFixed(2)+" MiB":"";
  $("packetJsonFileStatus").textContent=label+" · showing first "+PACKET_BODY_PREVIEW_CHARS.toLocaleString()+" characters"+suffix+" · complete body retained for sending";
  updatePacketPayloadCounter("Preview · first "+PACKET_BODY_PREVIEW_CHARS.toLocaleString()+" characters shown · full body retained");
 }else{
  const suffix=Number.isFinite(estimatedBytes)&&estimatedBytes>0?" · "+estimatedBytes.toLocaleString()+" bytes":"";
  $("packetJsonFileStatus").textContent=label+" · ready"+suffix;
  updatePacketPayloadCounter();
 }
}
async function loadPacketJsonFile(file){
 if(!file)return;
 if(file.size<1)throw new Error("The selected file is empty");
 if(file.size>PACKET_JSON_UPLOAD_MAX_BYTES)throw new Error("JSON file exceeds the 26 MiB upload limit");
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(bytes.length>=3&&bytes[0]===0xef&&bytes[1]===0xbb&&bytes[2]===0xbf)throw new Error("UTF-8 BOM is not accepted; save the JSON as UTF-8 without BOM");
 let text;
 try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes)}catch(_){throw new Error("File bytes are not valid UTF-8; binary or UTF-16/UTF-32 files are rejected")}
 if(text.trimStart()[0]!=="{")throw new Error("The file must contain a JSON object; its decoded first token is not '{'");
 let parsed;
 try{parsed=JSON.parse(text)}catch(error){throw new Error("Invalid JSON syntax: "+String(error&&error.message||error))}
 if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)||Object.getPrototypeOf(parsed)!==Object.prototype)throw new Error("Packet body must be a top-level JSON object");
 inspectPacketUploadJson(parsed,0);
 const label="Loaded "+String(file.name||"JSON file");
 setPacketPayloadObject(parsed,label,bytes.byteLength,text);
 $("packetGeneratorStatus").textContent="JSON bytes validated · UTF-8 · "+Object.keys(parsed).length+" top-level fields · "+bytes.byteLength.toLocaleString()+" bytes";
}
$("packetUploadJson").onclick=()=>$("packetJsonFile").click();
$("packetJsonFile").addEventListener("change",async event=>{
 const file=event.target.files&&event.target.files[0];if(!file)return;
 const button=$("packetUploadJson");button.disabled=true;button.textContent="Checking…";
 try{await loadPacketJsonFile(file);toast("JSON file validated and loaded")}
 catch(error){$("packetJsonFileStatus").textContent="Rejected · "+error.message;$("packetGeneratorStatus").textContent=error.message;toast(error.message)}
 finally{button.disabled=false;button.textContent="Upload JSON";event.target.value=""}
});
$("packetClearJson").onclick=()=>{
 packetLoadedPayload=null;packetLoadedFileName="";$("packetPayload").readOnly=false;$("packetPayload").maxLength=PACKET_BODY_PREVIEW_CHARS;$("packetPayload").value="{}";$("packetPayload").placeholder="Paste JSON here (maximum 5,000 editable characters), or upload a JSON file for larger bodies.";
 updatePacketPayloadCounter();
 $("packetJsonFileStatus").textContent="No JSON file loaded";$("packetGeneratorStatus").textContent="Loaded JSON cleared";
};
$("packetPayload").addEventListener("input",()=>{
 if(packetLoadedPayload!==null){packetLoadedPayload=null;packetLoadedFileName="";$("packetJsonFileStatus").textContent="Retained packet body cleared; using the JSON editor."}
 else if(packetLoadedFileName){packetLoadedFileName="";$("packetJsonFileStatus").textContent="Manual JSON editor active; loaded file reference cleared."}
 updatePacketPayloadCounter();
});
function packetTemplateValue(type){
 const normalized=String(type||"unknown").toLowerCase();
 if(["string","pstring"].includes(normalized))return "";
 if(["bool","boolean"].includes(normalized))return false;
 if(["uuid"].includes(normalized))return "00000000-0000-0000-0000-000000000000";
 if(["buffer","restbuffer","bytearray"].includes(normalized))return {$bytesBase64:""};
 if(["array"].includes(normalized))return [];
 if(["container","position","vec3f","vec3f64","vec3i16","packedchunkpos"].includes(normalized))return {};
 if(["varint","varlong","u8","u16","u32","u64","i8","i16","i32","i64","f32","f64","mapper","bitfield","bitflags"].includes(normalized))return 0;
 return null;
}
function buildPacketSchemaBody(){
 const packet=packetCatalogEntries.find(item=>item.name===$("packetName").value.trim());
 if(!packet)return {};
 const body={};for(const field of Array.isArray(packet.fields)?packet.fields:[]){if(!field.optional)body[field.name]=packetTemplateValue(field.type)}
 return body;
}
function packetGeneratorSizeBytes(){
 const value=Number($("packetGeneratorSize").value);
 if(!Number.isFinite(value)||!Number.isInteger(value)||value<0)throw new Error("Payload size must be a non-negative integer");
 const unit=$("packetGeneratorSizeUnit").value;const multiplier=unit==="mib"?1024*1024:unit==="kib"?1024:1;const bytes=value*multiplier;
 if(!Number.isSafeInteger(bytes)||bytes>PACKET_GENERATOR_MAX_BYTES)throw new Error("Generated payload is capped at 20,000,000 bytes");
 return bytes;
}
function packetPatternBytes(value,encoding){
 const text=String(value||"");
 if(encoding==="hex"){
  const hex=text.replace(/\s+/gu,"");if(!hex||hex.length%2!==0||!/^[0-9a-f]+$/iu.test(hex))throw new Error("Hex input must contain complete byte pairs, for example 414243");
  const bytes=new Uint8Array(hex.length/2);for(let i=0;i<bytes.length;i++)bytes[i]=parseInt(hex.slice(i*2,i*2+2),16);return bytes;
 }
 if(encoding==="base64"){
  if(!text||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(text))throw new Error("Base64 input is not canonical");
  let raw;try{raw=atob(text)}catch(_){throw new Error("Invalid Base64 input")}
  const bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);return bytes;
 }
 return packetTextEncoder.encode(text);
}
function packetRepeatBytes(pattern,size){
 if(size===0)return new Uint8Array(0);
 if(!pattern.length)throw new Error("Fill pattern cannot be empty for a non-empty payload");
 const output=new Uint8Array(size);
 for(let offset=0;offset<size;offset+=pattern.length)output.set(pattern.subarray(0,Math.min(pattern.length,size-offset)),offset);
 return output;
}
function packetBytesToBase64(bytes){
 let binary="";const chunkSize=0x8000;
 for(let offset=0;offset<bytes.length;offset+=chunkSize)binary+=String.fromCharCode(...bytes.subarray(offset,Math.min(bytes.length,offset+chunkSize)));
 return btoa(binary);
}
function packetGeneratedValue(bytes,encoding){
 if(encoding==="utf8"){
  try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes)}catch(_){throw new Error("Generated bytes are not valid UTF-8; choose Hex or Base64 for arbitrary binary data")}
 }
 return {$bytesBase64:packetBytesToBase64(bytes)};
}
function tokenizePacketScriptLine(line){
 const tokens=[];let value="";let quote="";let expand=true;let active=false;
 for(let i=0;i<line.length;i++){
  const char=line[i];
  if(quote){
   if(char===quote){quote="";continue}
   if(char==="\\"&&quote==='"'&&i+1<line.length){value+=line[++i];continue}
   value+=char;continue;
  }
  if(char==='"'||char==="'"){quote=char;expand=char!=="'";active=true;continue}
  if(/[;|&<>]/u.test(char)||char.charCodeAt(0)===96||(char==="$"&&line[i+1]==="("))throw new Error("Shell operators, command substitution and external commands are disabled");
  if(/\s/u.test(char)){if(active){tokens.push({value,expand});value="";expand=true;active=false}continue}
  value+=char;active=true;
 }
 if(quote)throw new Error("Unclosed quote in shell-like script");
 if(active)tokens.push({value,expand});
 return tokens;
}
function expandPacketScriptValue(token,variables){
 if(!token.expand)return token.value;
 return token.value.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/gu,(_match,braced,bare)=>{
  const name=braced||bare;
  if(!Object.prototype.hasOwnProperty.call(variables,name))throw new Error("Undefined shell variable: "+name);
  return variables[name];
 });
}
function packetSafePrintf(format,args){
 let output="";let argIndex=0;
 for(let i=0;i<format.length;i++){
  const char=format[i];
  if(char==="\\"&&i+1<format.length){const next=format[++i];output+=next==="n"?"\n":next==="r"?"\r":next==="t"?"\t":next;continue}
  if(char!=="%"){output+=char;continue}
  if(i+1>=format.length)throw new Error("Incomplete printf format");
  const spec=format[++i];if(spec==="%"){output+="%";continue}
  if(!["s","d","x","X"].includes(spec))throw new Error("printf supports only %s, %d, %x, %X and %%");
  if(argIndex>=args.length)throw new Error("printf is missing a format argument");
  const value=args[argIndex++];
  if(spec==="s")output+=value;
  else{
   const number=Number(value);if(!Number.isSafeInteger(number))throw new Error("printf numeric formats require safe integers");
   if(spec==="d")output+=String(number);else{const hex=number.toString(16);output+=spec==="X"?hex.toUpperCase():hex}
  }
 }
 if(argIndex<args.length)throw new Error("printf received unused arguments");
 return output;
}
function runPacketShellScript(script){
 if(packetByteLength(script)>32768)throw new Error("Shell-like script is limited to 32 KiB");
 const lines=String(script||"").split(/\r?\n/u);
 if(lines.length>64)throw new Error("Shell-like script is limited to 64 lines");
 const variables=Object.create(null);const chunks=[];let outputBytes=0;
 function append(text){
  const bytes=packetByteLength(text);
  if(outputBytes+bytes>PACKET_GENERATOR_MAX_BYTES)throw new Error("Shell output exceeds 20,000,000 bytes");
  chunks.push(text);outputBytes+=bytes;
 }
 for(let lineNumber=0;lineNumber<lines.length;lineNumber++){
  const line=lines[lineNumber].trim();if(!line||line.startsWith("#"))continue;
  const assignment=line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u);
  if(assignment){
   const tokens=tokenizePacketScriptLine(assignment[2]);
   if(tokens.length>1)throw new Error("Line "+(lineNumber+1)+": variable assignment must contain one quoted or unquoted value");
   const value=tokens.length?expandPacketScriptValue(tokens[0],variables):"";
   if(packetByteLength(value)>4096)throw new Error("Shell variables are limited to 4 KiB");
   variables[assignment[1]]=value;continue;
  }
  const tokens=tokenizePacketScriptLine(line);if(!tokens.length)continue;
  const args=tokens.map(token=>expandPacketScriptValue(token,variables));const command=args.shift();
  if(command==="repeat"){
   if(args.length!==2)throw new Error("repeat syntax: repeat COUNT TEXT");
   const count=Number(args[0]);
   if(!Number.isSafeInteger(count)||count<0||count>PACKET_GENERATOR_MAX_BYTES)throw new Error("repeat count must be an integer from 0 to 20,000,000");
   const repeated=args[1];const bytes=packetByteLength(repeated)*count;
   if(outputBytes+bytes>PACKET_GENERATOR_MAX_BYTES)throw new Error("Shell output exceeds 20,000,000 bytes");
   append(repeated.repeat(count));
  }else if(command==="emit"){
   append(args.join(" "));
  }else if(command==="echo"){
   append(args.join(" ")+"\n");
  }else if(command==="printf"){
   if(!args.length)throw new Error("printf requires a format string");
   append(packetSafePrintf(args[0],args.slice(1)));
  }else{
   throw new Error("Unsupported shell-like command on line "+(lineNumber+1)+": "+command+". Allowed: repeat, printf, echo, emit");
  }
 }
 return {text:chunks.join(""),bytes:outputBytes};
}
function generatePacket(){
 try{
  const mode=$("packetGeneratorMode").value;const name=$("packetName").value.trim();
  if(!/^[a-z][a-z0-9_]{0,63}$/u.test(name))throw new Error("Enter a valid protocol packet name first");
  if(mode==="schema"){
   if(!packetCatalogEntries.some(item=>item.name===name))throw new Error("Choose a packet from the version-aware catalog for schema generation");
   const body=buildPacketSchemaBody();
   setPacketPayloadObject(body,"Generated protocol schema",0);
   $("packetJsonFileStatus").textContent="Generated protocol schema · "+Object.keys(body).length+" fields"+(packetLoadedPayload!==null?" · preview truncated to 5,000 characters":"");
   $("packetGeneratorStatus").textContent="Protocol field skeleton generated. Complete complex or null fields before sending.";
   toast("Protocol packet skeleton generated");return;
  }
  const field=$("packetGeneratorField").value.trim();
  if(!/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(field)||["__proto__","prototype","constructor"].includes(field))throw new Error("Payload field must be a safe identifier (1–64 characters)");
  const encoding=$("packetGeneratorEncoding").value;let byteArray;
  if(mode==="fixed"){
   const size=packetGeneratorSizeBytes();const pattern=packetPatternBytes($("packetGeneratorFill").value,encoding);
   byteArray=packetRepeatBytes(pattern,size);
  }else if(mode==="shell"){
   const result=runPacketShellScript($("packetShellScript").value);byteArray=packetPatternBytes(result.text,encoding);
   if(byteArray.length>PACKET_GENERATOR_MAX_BYTES)throw new Error("Shell output exceeds 20,000,000 bytes");
  }else throw new Error("Unknown packet generator mode");
  const body=buildPacketSchemaBody();body[field]=packetGeneratedValue(byteArray,encoding);
  const estimatedBytes=byteArray.length*(encoding==="utf8"?6:4/3)+128;
  setPacketPayloadObject(body,mode==="fixed"?"Generated fixed-size payload":"Generated shell payload",estimatedBytes);
  $("packetGeneratorStatus").textContent="Generated "+byteArray.length.toLocaleString()+" bytes in "+field+" · "+encoding.toUpperCase()+" · JSON stays in memory when large";
  toast("Packet payload generated");
 }catch(error){$("packetGeneratorStatus").textContent="Generation failed · "+error.message;toast(error.message)}
}
$("packetBuildTemplate").onclick=generatePacket;
$("packetGeneratorMode").addEventListener("change",()=>{
 const mode=$("packetGeneratorMode").value;
 $("packetShellScript").closest("label").classList.toggle("hidden",mode!=="shell");
 $("packetGeneratorFill").closest("label").classList.toggle("hidden",mode==="schema");
 $("packetGeneratorSize").closest("label").classList.toggle("hidden",mode==="schema"||mode==="shell");
 $("packetGeneratorField").closest("label").classList.toggle("hidden",mode==="schema");
 $("packetGeneratorEncoding").closest("label").classList.toggle("hidden",mode==="schema");
});
$("packetGeneratorMode").dispatchEvent(new Event("change"));
function renderPacketFlow(status){
 const box=$("packetFlow");if(!box)return;box.replaceChildren();
 const flows=Array.isArray(status?.packetFlows)?status.packetFlows:[];
 const flow=flows.length?flows[flows.length-1]:null;
 if(!flow){const empty=document.createElement("div");empty.className="packet-flow-empty";empty.textContent="Send a packet to see its route.";box.append(empty);return;}
 const head=document.createElement("div");head.className="packet-flow-head";
 const title=document.createElement("div");title.className="packet-flow-title";title.textContent=flow.packet||"Packet";
 const state=document.createElement("div");state.className="packet-flow-state";state.textContent=String(flow.status||"pending").replace(/_/gu," ");
 head.append(title,state);box.append(head);
 for(const step of (Array.isArray(flow.events)?flow.events:[])){
  const item=document.createElement("div");item.className="packet-flow-step "+(step.status||"");
  const icon=document.createElement("span");icon.className="packet-flow-icon";
  const content=document.createElement("div");
  const label=document.createElement("div");label.className="packet-flow-label";label.textContent=step.label||step.stage||"Packet stage";
  const detail=document.createElement("div");detail.className="packet-flow-detail";
  const time=step.at?new Date(step.at).toLocaleTimeString():"";
  detail.textContent=[step.detail,time].filter(Boolean).join(" · ");
  content.append(label,detail);item.append(icon,content);box.append(item);
 }
}
function recordPacketClientError(action,error,packetName){
 const now=new Date().toISOString();
 packetClientLogFlows.push({
  id:"ui-"+(++packetClientLogSequence),
  botId:activeBotId,
  packet:packetName||"(invalid packet body)",
  action,
  status:"rejected",
  startedAt:now,
  updatedAt:now,
  events:[{stage:"client_request",label:"Packet Lab request failed before a server-side flow was returned",detail:String(error&&error.message||error||"Packet request failed").slice(0,180),status:"failed",at:now}]
 });
 packetClientLastError=packetClientLogFlows[packetClientLogFlows.length-1];
 if(packetClientLogFlows.length>20)packetClientLogFlows.splice(0,packetClientLogFlows.length-20);
 renderPacketLogs(packetLogFlows);
}
function renderPacketLogs(flows){
 const box=$("packetLogContent");if(!box)return;
 if(Array.isArray(flows))packetLogFlows=flows;
 const allFlows=packetLogFlows.concat(packetClientLogFlows.filter(flow=>flow.botId===activeBotId)).slice(-20);
 const pinned=box.scrollHeight-box.scrollTop-box.clientHeight<48;
 const query=$("packetLogSearch").value.trim().toLowerCase();
 const mode=$("packetLogFilter").value;
 box.replaceChildren();
 let visibleEvents=0;
 const exportLines=[];
 for(const flow of allFlows){
  const events=Array.isArray(flow.events)?flow.events:[];
  const failedFlow=["failed","rejected"].includes(String(flow.status||"").toLowerCase());
  const flowText=[flow.packet,flow.action,flow.status,flow.id].filter(Boolean).join(" ").toLowerCase();
  const matching=events.filter(event=>{
   const stage=String(event.stage||"");
   const label=String(event.label||"");
   const detail=String(event.detail||"");
   const eventStatus=String(event.status||"").toLowerCase();
   if(mode==="errors"&&!failedFlow&&eventStatus!=="failed")return false;
   if(mode==="transport"&&!/(protocol|transport|tcp|socket)/iu.test(stage+" "+label))return false;
   return !query||(flowText+" "+stage+" "+label+" "+detail).toLowerCase().includes(query);
  });
  if(!matching.length)continue;
  visibleEvents+=matching.length;
  const card=document.createElement("article");
  card.className="packet-log-flow"+(failedFlow?" failed":"");
  const head=document.createElement("div");head.className="packet-log-flow-head";
  const title=document.createElement("div");title.className="packet-log-flow-title";
  title.textContent="#"+String(flow.id)+" · "+String(flow.packet||"Unknown packet")+(flow.action?" · "+String(flow.action):"");
  const state=document.createElement("span");state.className="packet-log-flow-state";
  state.textContent=String(flow.status||"pending").replace(/_/gu," ");
  head.append(title,state);card.append(head);
  for(const event of matching){
   const row=document.createElement("div");
   const eventStatus=String(event.status||"info").toLowerCase();
   row.className="packet-log-event "+(eventStatus==="failed"?"failed":eventStatus==="active"?"active":"");
   const time=document.createElement("span");time.className="packet-log-time";
   const parsedTime=event.at?new Date(event.at):null;
   time.textContent=parsedTime&&!Number.isNaN(parsedTime.getTime())?parsedTime.toLocaleTimeString():"—";
   const level=document.createElement("span");level.className="packet-log-level";
   level.textContent=(eventStatus==="failed"?"ERROR":eventStatus==="active"?"ACTIVE":"OK")+" · "+String(event.stage||"event");
   const detail=document.createElement("div");detail.className="packet-log-detail";
   detail.textContent=String(event.label||"Packet event")+(event.detail?" — "+String(event.detail):"");
   row.append(time,level,detail);card.append(row);
   exportLines.push([event.at||flow.startedAt||"", "#"+String(flow.id), flow.packet||"", eventStatus.toUpperCase(), event.stage||"", event.label||"", event.detail||""].join(" | "));
  }
  box.append(card);
 }
 $("packetLogCount").textContent=String(visibleEvents)+" events";
 if(!visibleEvents){
  const empty=document.createElement("div");empty.className="packet-log-empty";
  empty.textContent=allFlows.length?"No packet events match this filter.":"No Packet Lab events yet.";
  box.append(empty);
 }
 if(pinned)box.scrollTop=box.scrollHeight;
 packetLogExportText=exportLines.join("\n");
}
function setPacketStreamBadge(label,state){
 const badge=$("packetStreamBadge");if(!badge)return;
 badge.textContent=label;
 badge.className="packet-state-pill "+(state||"idle");
}
function packetBytesLabel(value){
 const bytes=Number(value);
 if(!Number.isFinite(bytes)||bytes<0)return "—";
 if(bytes>=1024*1024)return (bytes/(1024*1024)).toFixed(2)+" MiB";
 if(bytes>=1024)return (bytes/1024).toFixed(1)+" KiB";
 return Math.round(bytes)+" B";
}
function renderPacketStatus(status){
 const stream=status.stream||null;
 const flows=Array.isArray(status.packetFlows)?status.packetFlows:[];
 const serverFlow=flows.length?flows[flows.length-1]:null;
 const localFlow=packetClientLastError&&packetClientLastError.botId===activeBotId?packetClientLastError:null;
 const flow=localFlow||serverFlow;
 const active=Boolean(stream&&stream.running===true);
 const paused=Boolean(active&&stream.paused);
 const stopReason=stream&&!active?stream.stopReason:null;
 const failedReasons=["start_failed","transport_error","send_error","reconnect_wait_limit_reached","stream_identity_changed"];
 const failed=Boolean(failedReasons.includes(stopReason)||(flow&&["failed","rejected"].includes(String(flow.status||"").toLowerCase())));
 const lines=[];
 if(active){
  setPacketStreamBadge(paused?"PAUSED":"RUNNING",paused?"paused":"running");
  const packet= status.packet||flow&&flow.packet||"Unknown packet";
  lines.push((paused?"STREAM PAUSED":"STREAM RUNNING")+" · "+packet);
  lines.push("Packets: "+Number(stream.sentPackets||0)+" / "+Number(stream.maxTotalPackets||0));
  lines.push("Bytes: "+packetBytesLabel(stream.sentBytes)+" / "+packetBytesLabel(stream.maxTotalBytes));
  lines.push("Active time: "+(Number(stream.elapsedMs||0)/1000).toFixed(1)+"s / "+(Number(stream.durationLimitMs||0)/1000).toFixed(1)+"s");
  if(stream.resumeOnReconnect)lines.push("Reconnect mode: pause and resume · wait "+Math.round(Number(stream.reconnectWaitMs||0)/1000)+"s / "+Math.round(Number(stream.maxReconnectWaitMs||0)/1000)+"s");
 }else if(stopReason){
  setPacketStreamBadge(failed?"FAILED":"STOPPED",failed?"failed":"stopped");
  lines.push((failed?"STREAM FAILED":"STREAM STOPPED")+" · "+String(stopReason).replace(/_/gu," "));
  lines.push("Final packets: "+Number(stream.sentPackets||0)+" / "+Number(stream.maxTotalPackets||0));
  lines.push("Final bytes: "+packetBytesLabel(stream.sentBytes)+" / "+packetBytesLabel(stream.maxTotalBytes));
  if(Number.isFinite(Number(stream.elapsedMs)))lines.push("Elapsed: "+(Number(stream.elapsedMs)/1000).toFixed(2)+"s");
 }else if(flow&&["failed","rejected"].includes(String(flow.status||"").toLowerCase())){
  setPacketStreamBadge("FAILED","failed");
  const lastEvent=Array.isArray(flow.events)?flow.events.at(-1):null;
  lines.push("REQUEST REJECTED · "+(flow.packet||"Unknown packet"));
  if(lastEvent)lines.push(String(lastEvent.label||"Validation failed")+(lastEvent.detail?" · "+lastEvent.detail:""));
 }else if(flow){
  setPacketStreamBadge("SENT","stopped");
  lines.push("Last packet: "+(flow.packet||"—")+" · "+String(flow.status||"pending").replace(/_/gu," "));
  if(flow.updatedAt)lines.push("Last activity: "+new Date(flow.updatedAt).toLocaleTimeString());
 }else{
  setPacketStreamBadge("IDLE","idle");
  lines.push("No stream is running. Configure a packet and select Start stream.");
 }
 const connection=status.connection||{};
 if(connection.canSend===true){
  lines.push("Minecraft connection: READY · "+String(connection.protocolState||"unknown"));
 }else{
  lines.push("Minecraft connection: NOT READY · "+String(connection.protocolState||"disconnected"));
 }
 if(status.identity&&status.identity.username){
  lines.push("Identity: "+status.identity.username+" @ "+(status.identity.server||"unknown server"));
 }
 if(status.lastError&&!lines.some(line=>line.includes(status.lastError)))lines.push("Last error: "+status.lastError);
 $("packetStatus").textContent=lines.join("\n");
 $("packetStart").disabled=active;
 $("packetSend").disabled=active;
 $("packetStop").disabled=!active;
}
async function loadPacketStatus(){
 try{
  const data=await(await api("/api/packet/status")).json();const status=data.status||{};
  $("packetBotLabel").textContent=activeBotId==="primary"?"Primary bot":(botSessions.find(bot=>bot.id===activeBotId)?.username||"Selected bot");
  renderPacketFlow(status);
  renderPacketLogs(status.packetFlows);
  renderPacketStatus(status);
 }catch(error){
  if(!String(error.message).includes("Session expired")){
   setPacketStreamBadge("STATUS ERROR","failed");
   $("packetStatus").textContent="COULD NOT READ PACKET STATUS · "+error.message;
  }
 }
}
async function loadPacketPoolStatus(){
 try{
  const response=await api("/api/packet/pool/status");
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Worker Pool status unavailable");
  const status=data.status||{};const state=String(status.state||"idle").toUpperCase();
  $("packetPoolBadge").textContent=state;
  $("packetPoolBadge").className="packet-state-pill "+(status.running?"running":state==="STOPPED"||state==="COMPLETED"?"stopped":"idle");
  const lines=[
   "STATE: "+state,
   "TARGET: "+(status.target||"—"),
   "WORKERS: "+(status.activeWorkers||0)+"/"+(status.workerCount||0),
   "AGGREGATE: "+(status.sentPackets||0)+" packets · "+(status.sentBytes||0)+" bytes sent"
  ];
  if(status.limits)lines.push("CEILING: "+status.limits.aggregatePacketsPerSecond+" packets/sec · "+status.limits.aggregateBytesPerSecond+" bytes/sec · "+status.limits.durationMs+" ms");
  for(const worker of status.workers||[]){
   lines.push((worker.username||worker.id)+": "+(worker.running?"STREAMING":worker.connected?"CONNECTED / IDLE":"DISCONNECTED")+" · "+worker.sentPackets+" packets · "+worker.sentBytes+" bytes"+(worker.error?" · "+worker.error:""));
  }
  if(packetPoolLastError)lines.push("LAST START ERROR: "+packetPoolLastError);
  $("packetPoolStatus").textContent=lines.join("\n");
  const selectedCount=$("packetPoolWorkers").selectedOptions.length;
  $("packetPoolStart").disabled=status.running||selectedCount<2||selectedCount>4;
  $("packetPoolStop").disabled=!status.running;
 }catch(error){
  if(!String(error.message).includes("Session expired")){
   $("packetPoolBadge").textContent="UNAVAILABLE";
   $("packetPoolBadge").className="packet-state-pill failed";
   $("packetPoolStatus").textContent="WORKER POOL STATUS · "+error.message+(packetPoolLastError?"\nLAST START ERROR: "+packetPoolLastError:"");
   $("packetPoolStop").disabled=true;
  }
 }
}
async function packetPoolAction(action){
 const startButton=$("packetPoolStart"),stopButton=$("packetPoolStop");
 const button=action==="start"?startButton:stopButton;
 const original=button.textContent;button.disabled=true;button.classList.add("is-loading");
 button.textContent=action==="start"?"Starting pool…":"Stopping all workers…";
 if(action==="start")packetPoolLastError="";
 try{
  let payload={};
  if(action==="start"){
   const packetBody=packetLoadedPayload!==null?packetLoadedPayload:JSON.parse($("packetPayload").value||"{}");
   payload={
    workerIds:Array.from($("packetPoolWorkers").selectedOptions).map(option=>option.value),
    stage:$("packetStage").value,name:$("packetName").value.trim(),payload:packetBody,
    bytesPerSecond:Number($("packetPoolBps").value),
    packetsPerSecond:Number($("packetPoolPps").value),
    durationMs:Number($("packetPoolDuration").value),
    maxTotalPackets:Number($("packetPoolPackets").value),
    maxTotalBytes:Number($("packetPoolBytes").value)
   };
  }
  const response=await api("/api/packet/pool/"+action,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Worker Pool request failed");
  packetPoolLastError="";
  await loadPacketPoolStatus();toast(action==="start"?"Worker Pool started":"Emergency stop sent to every worker");
 }catch(error){
  packetPoolLastError=String(error&&error.message||error||"Worker Pool request failed");
  await loadPacketPoolStatus();
  $("packetPoolStatus").textContent="WORKER POOL REQUEST FAILED · "+packetPoolLastError;
  toast(packetPoolLastError);
 }finally{
  button.disabled=false;button.classList.remove("is-loading");button.textContent=original;
  // Keep the failure visible after refreshing counters; loadPacketPoolStatus
  // appends packetPoolLastError instead of overwriting it.
  await loadPacketPoolStatus();
 }
}
$("packetPoolStart").onclick=()=>packetPoolAction("start");
$("packetPoolStop").onclick=()=>packetPoolAction("stop");
setInterval(loadPacketPoolStatus,2500);
$("packetForm").onsubmit=event=>{event.preventDefault();};
$("packetSend").onclick=async()=>{try{await packetAction("send")}catch(error){toast(error.message)}};
$("packetStart").onclick=async()=>{try{await packetAction("start")}catch(error){toast(error.message)}};
$("packetStop").onclick=async()=>{try{await packetAction("stop")}catch(error){toast(error.message)}};
$("packetLogFilter").addEventListener("change",()=>renderPacketLogs(packetLogFlows));
$("packetLogSearch").addEventListener("input",()=>renderPacketLogs(packetLogFlows));
$("packetLogCopy").onclick=()=>{
 if(!packetLogExportText){toast("There are no visible Packet Lab log events to copy");return}
 copyTextToClipboard(packetLogExportText,"Copied Packet Lab activity log");
};

function view(name,push=true){
 currentView=name;document.querySelectorAll(".view").forEach(x=>x.classList.toggle("hidden",x.id!==name));document.querySelectorAll("[data-view]").forEach(x=>x.classList.toggle("active",x.dataset.view===name));
 const meta={overview:["Overview","Live bot status and controls"],bots:["Bots",""],console:["Console",""],logs:["Logs",""],tools:["Tools",""],"ai-context":["AI context",""],"developer-tools":["Code tools",""],packets:["Packet Lab",""],"proxy-pool":["Proxy Pool",""],"dashboard-settings":["Dashboard settings",""],files:["Data & files",""]};
 const page=meta[name]||meta.overview;$("pageTitle").textContent=page[0];$("pageSubtitle").textContent=page[1];$("liveIndicator").classList.toggle("hidden",name!=="overview");
 const lockOverlay=$("sectionLockOverlay");if(isSectionDisabled(name)){if(lockOverlay){$("sectionLockMessage").textContent=sectionAccessMessage(name);lockOverlay.classList.remove("hidden");lockOverlay.setAttribute("aria-label","Section locked");$("app").classList.add("section-locked")}if(packetFlowPoll){clearInterval(packetFlowPoll);packetFlowPoll=null}if(push){const hash="#"+name;if(location.hash!==hash)history.pushState({view:name},"",hash)}return}else if(lockOverlay){lockOverlay.classList.add("hidden");lockOverlay.removeAttribute("aria-label");$("app").classList.remove("section-locked")}
 if(name==="overview")refresh();if(name==="bots")loadBots();if(name==="files"){loadFiles();loadStorageStatus()}if(name==="console")loadConsole();if(name==="logs")loadLogs();
 if(name==="packets"){loadPacketStatus();loadPacketCatalog();if(packetFlowPoll)clearInterval(packetFlowPoll);packetFlowPoll=setInterval(loadPacketStatus,500)}else if(packetFlowPoll){clearInterval(packetFlowPoll);packetFlowPoll=null}
 if(name==="proxy-pool")loadProxyPool();
 if(name==="dashboard-settings")loadDashboardSettings();if(name==="ai-context")loadAiContextSettings();
 if(name==="tools"){currentToolName="";$("toolCatalogView").classList.remove("hidden");$("toolDetailView").classList.add("hidden");loadTools()}
 if(name==="developer-tools"){currentDeveloperToolId="";$("developerToolCatalogView").classList.remove("hidden");$("developerToolDetailView").classList.add("hidden");loadDeveloperTools()}
 if(dashboardAccess.visitor)lockVisitorControls($("app"));
 if(push){const hash="#"+name;if(location.hash!==hash)history.pushState({view:name},"",hash)}
}

function formatReconnectDuration(milliseconds){
 if(!Number.isFinite(milliseconds))return "—";
 const total=Math.max(0,Math.ceil(milliseconds/1000));
 const hours=Math.floor(total/3600),minutes=Math.floor((total%3600)/60),seconds=total%60;
 if(hours)return hours+"h "+minutes+"m";
 if(minutes)return minutes+"m "+seconds+"s";
 return seconds+"s";
}
async function refresh(){
 const requestedBotId=activeBotId;
 try{
  const d=await(await api("/api/status")).json();
  if(requestedBotId!==activeBotId)return;
  const kind=getBotVisualState(d);
  const stateLabel=getBotStateLabel(kind);
  $("overviewSelectedTitle").textContent=d.username||"No bot selected";
  $("pageSubtitle").textContent=(d.username||"Selected bot")+" · Live session overview";
  $("sConnection").textContent=stateLabel;
  $("sStatusPill").className="overview-state-pill "+kind;
  $("sStatusDot").className="dot";
  $("sServer").textContent=d.server||"Server not available";
  $("sUsername").textContent=d.username||"—";
  $("sUptime").textContent=d.uptime||"—";
  $("sPing").textContent=Number.isFinite(d.ping)?d.ping+" ms":"—";
  $("sPlayers").textContent=d.players??"—";
  $("sVitals").textContent=d.health==null?"—":d.health+" / "+(d.food??"—");
  $("sDimension").textContent=d.dimension||"—";
  $("sPosition").textContent=d.position||"—";
  $("sProtocol").textContent=String(d.protocolState||"—").toUpperCase();
  $("sPanel").textContent=dashboardAccess.visitor?"Visitor · Read only":"Authenticated";
  const reconnect=d.reconnect&&typeof d.reconnect==="object"?d.reconnect:{};
  const retryMs=Number.isFinite(reconnect.remainingMs)?reconnect.remainingMs:null;
  $("sLastReason").textContent=d.lastDisconnectReason||reconnect.lastReason||"No recent disconnect";
  $("sNextRetry").textContent=retryMs===null
   ? (kind==="connected"?"No retry scheduled":d.state==="offline"?"Automatic retry paused":"Waiting for retry state")
   : "Retry in "+formatReconnectDuration(retryMs);
  $("sRetryPolicy").textContent=reconnect.mode||"No retry policy recorded";
  $("sUpdatedAt").textContent=new Date().toLocaleTimeString();
  renderOverviewFleet();
  refreshOverviewProxyStats();
 }catch(e){if(!String(e.message).includes("Session expired"))toast(e.message)}
}
async function refreshCurrent(){const button=$("refresh");if(button){button.classList.add("refresh-spin");button.disabled=true}try{await refresh();if(currentView==="console")await loadConsole();else if(currentView==="files")await loadFiles();else if(currentView==="logs")await loadLogs();else if(currentView==="tools")await loadTools(true);else if(currentView==="ai-context")await loadAiContextSettings(true);else if(currentView==="packets")await loadPacketStatus()}finally{if(button){button.classList.remove("refresh-spin");button.disabled=false}}}
function splitTime(line){const match=/^\[([^\]]{4,24})\]\s*/u.exec(line);return match?{time:match[1],text:line.slice(match[0].length)}:{time:"",text:line}}
function parseAnsiSgrSegments(value){
 const source=String(value??"");
 const segments=[];
 const state={fg:null,bg:null,bold:false,dim:false,italic:false,underline:false,strike:false,inverse:false};
 const palette=["#000000","#aa0000","#00aa00","#aa5500","#0000aa","#aa00aa","#00aaaa","#aaaaaa","#555555","#ff5555","#55ff55","#ffff55","#5555ff","#ff55ff","#55ffff","#ffffff"];
 const toHex=channel=>Math.max(0,Math.min(255,channel)).toString(16).padStart(2,"0");
 const xtermColor=index=>{
  const n=Math.max(0,Math.min(255,Math.floor(index)));
  if(n<16)return palette[n];
  if(n>=232){const gray=8+(n-232)*10;return "#"+toHex(gray)+toHex(gray)+toHex(gray)}
  const cube=n-16,levels=[0,95,135,175,215,255];
  return "#"+toHex(levels[Math.floor(cube/36)])+toHex(levels[Math.floor(cube%36/6)])+toHex(levels[cube%6]);
 };
 const snapshot=()=>{
  const style={};
  const foreground=state.inverse?(state.bg||"#0b1119"):state.fg;
  const background=state.inverse?(state.fg||"#e7edf5"):state.bg;
  if(foreground)style.color=foreground;
  if(background)style.backgroundColor=background;
  if(state.bold)style.fontWeight="700";
  if(state.dim)style.opacity="0.72";
  if(state.italic)style.fontStyle="italic";
  const decorations=[];
  if(state.underline)decorations.push("underline");
  if(state.strike)decorations.push("line-through");
  if(decorations.length)style.textDecoration=decorations.join(" ");
  return style;
 };
 const append=(text)=>{
  if(text)segments.push({text,style:snapshot()});
 };
 const apply=(raw)=>{
  const codes=raw===""?[0]:raw.split(/[;:]/u).map(part=>part===""?0:Number(part));
  for(let i=0;i<codes.length;i++){
   const code=Number.isFinite(codes[i])?codes[i]:0;
   if(code===0){state.fg=null;state.bg=null;state.bold=false;state.dim=false;state.italic=false;state.underline=false;state.strike=false;state.inverse=false;continue}
   if(code===1){state.bold=true;continue}
   if(code===2){state.dim=true;continue}
   if(code===3){state.italic=true;continue}
   if(code===4){state.underline=true;continue}
   if(code===7){state.inverse=true;continue}
   if(code===9){state.strike=true;continue}
   if(code===22){state.bold=false;state.dim=false;continue}
   if(code===23){state.italic=false;continue}
   if(code===24){state.underline=false;continue}
   if(code===27){state.inverse=false;continue}
   if(code===29){state.strike=false;continue}
   if(code===39){state.fg=null;continue}
   if(code===49){state.bg=null;continue}
   if(code>=30&&code<=37){state.fg=palette[code-30];continue}
   if(code>=40&&code<=47){state.bg=palette[code-40];continue}
   if(code>=90&&code<=97){state.fg=palette[code-90+8];continue}
   if(code>=100&&code<=107){state.bg=palette[code-100+8];continue}
   if(code===38||code===48){
    const target=code===38?"fg":"bg";
    const mode=codes[i+1];
    if(mode===5&&Number.isFinite(codes[i+2])){
     state[target]=xtermColor(codes[i+2]);i+=2;continue;
    }
    if(mode===2&&[codes[i+2],codes[i+3],codes[i+4]].every(Number.isFinite)){
     state[target]="#"+toHex(codes[i+2])+toHex(codes[i+3])+toHex(codes[i+4]);i+=4;continue;
    }
   }
  }
 };
 const sgr=/(?:\u001b\[|\u009b|\[)([0-9;:]*)m/gu;
 let cursor=0,match;
 while((match=sgr.exec(source))!==null){
  append(source.slice(cursor,match.index));
  apply(match[1]);
  cursor=sgr.lastIndex;
 }
 let tail=source.slice(cursor);
 tail=tail
  .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/gu,"")
  .replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu,"")
  .replace(/\u009b[0-?]*[ -/]*[@-~]/gu,"")
  .replace(/\u001b/gu,"")
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu,"");
 append(tail);
 return segments;
}
function appendAnsiText(target,value){
 for(const segment of parseAnsiSgrSegments(value)){
  if(!segment.text)continue;
  const span=document.createElement("span");
  const style=segment.style;
  if(style.color)span.style.color=style.color;
  if(style.backgroundColor)span.style.backgroundColor=style.backgroundColor;
  if(style.fontWeight)span.style.fontWeight=style.fontWeight;
  if(style.fontStyle)span.style.fontStyle=style.fontStyle;
  if(style.opacity)span.style.opacity=style.opacity;
  if(style.textDecoration)span.style.textDecoration=style.textDecoration;
  span.append(document.createTextNode(segment.text));
  target.append(span);
 }
}
function renderChat(lines){const box=$("consoleChat");const pinned=box.scrollHeight-box.scrollTop-box.clientHeight<48;box.replaceChildren();const safe=Array.isArray(lines)?lines.slice(-160):[];$("chatCount").textContent=String(safe.length);if(!safe.length){const empty=document.createElement("div");empty.className="feed-empty";empty.textContent="No chat messages yet";box.append(empty);return}for(const line of safe){const item=splitTime(String(line));const row=document.createElement("div");row.className="chat-row";const time=document.createElement("span");time.className="feed-time";time.textContent=item.time;const body=document.createElement("div");body.className="chat-body";const match=/^([^:]{1,24}):\s*(.*)$/u.exec(item.text);if(match){const speaker=document.createElement("span");speaker.className="chat-speaker";appendAnsiText(speaker,match[1]);const message=document.createElement("span");appendAnsiText(message,match[2]);body.append(speaker,message)}else appendAnsiText(body,item.text);row.append(time,body);box.append(row)}if(pinned)box.scrollTop=box.scrollHeight}
function eventKind(text){if(/\[(?:ERROR|FATAL)\]|\b(?:error|fatal|exception|crash)\b/iu.test(text))return"error";if(/\[(?:WARN|WARNING)\]|\b(?:warning|blocked|timeout)\b/iu.test(text))return"warn";if(/\[(?:AUTH|CONNECTED|SUCCESS)\]|\b(?:connected|authenticated|ready|success)\b/iu.test(text))return"success";return"info"}
function renderEvents(lines){const box=$("consoleLogs");const pinned=box.scrollHeight-box.scrollTop-box.clientHeight<48;box.replaceChildren();const safe=Array.isArray(lines)?lines.slice(-160):[];const filtered=safe.filter(line=>eventFilter==="all"||eventKind(String(line))===eventFilter);$("eventCount").textContent=String(safe.length);if(!filtered.length){const empty=document.createElement("div");empty.className="feed-empty";empty.textContent=safe.length?"No events match this filter":"No runtime events yet";box.append(empty);return}for(const line of filtered){const item=splitTime(String(line));const row=document.createElement("div");row.className="event-row "+eventKind(item.text);const time=document.createElement("span");time.className="feed-time";time.textContent=item.time;const tag=document.createElement("span");tag.className="event-tag";const label=/\[([A-Z_-]{2,12})\]/u.exec(item.text);tag.textContent=label?label[1]:eventKind(item.text).toUpperCase();const body=document.createElement("div");body.className="event-body";body.textContent=item.text.replace(/^\[[A-Z_-]{2,12}\]\s*/u,"");row.append(time,tag,body);box.append(row)}if(pinned)box.scrollTop=box.scrollHeight}
async function loadConsole(){try{const d=await(await api("/api/console")).json();latestConsoleChat=Array.isArray(d.chat)?d.chat.slice(-700):[];latestConsoleEvents=Array.isArray(d.logs)?d.logs.slice(-700):[];renderChat(latestConsoleChat);renderEvents(latestConsoleEvents)}catch(e){if(!String(e.message).includes("Session expired"))toast(e.message)}}
async function copyTextToClipboard(value,successMessage){
 try{
  let copied=false;
  if(navigator.clipboard&&typeof navigator.clipboard.writeText==="function"){
   try{await navigator.clipboard.writeText(value);copied=true}catch(_){}
  }
  if(!copied){
   const area=document.createElement("textarea");area.value=value;area.setAttribute("readonly","");area.style.position="fixed";area.style.opacity="0";document.body.append(area);area.select();
   try{copied=document.execCommand("copy")}finally{area.remove()}
  }
  if(!copied)throw new Error("Clipboard access is unavailable");
  toast(successMessage);return true;
 }catch(_){toast("Could not copy text; check browser clipboard permissions");return false}
}
async function copyConsoleFeed(kind){
 const lines=(kind==="chat"?latestConsoleChat:latestConsoleEvents).slice(-700);
 if(!lines.length){toast("There are no "+(kind==="chat"?"chat messages":"events")+" to copy");return}
 await copyTextToClipboard(lines.join("\n"),"Copied "+lines.length+" "+(kind==="chat"?"chat messages":"events"));
}
$("copyChatFeed").onclick=()=>copyConsoleFeed("chat");
$("copyEventFeed").onclick=()=>copyConsoleFeed("events");

async function copyLogRecord(value){return copyTextToClipboard(value,"Log record copied")}
function logRequestUrl(file){return "/api/log-file?file="+encodeURIComponent(file)}
function renderLogEntries(lines){
 const box=$("logContent"),pinned=box.scrollHeight-box.scrollTop-box.clientHeight<48,query=$("logSearch").value.trim().toLowerCase();
 box.replaceChildren();
 const filtered=(Array.isArray(lines)?lines:[]).filter(line=>!query||String(line).toLowerCase().includes(query));
 $("logCount").textContent=String(filtered.length);
 if(!filtered.length){const empty=document.createElement("div");empty.className="log-empty";empty.textContent=lines&&lines.length?"No records match this search":"This log has no records yet";box.append(empty);return}
 for(const raw of filtered.slice(-500)){
  let record=null;try{record=JSON.parse(raw)}catch(_){}
  const row=document.createElement("article");
  const level=record&&typeof record.level==="string"?record.level.toLowerCase():"raw";
  row.className="log-entry "+(["trace","debug","info","warn","error","fatal"].includes(level)?level:"");
  const head=document.createElement("div");head.className="log-entry-head";
  const copy=document.createElement("button");copy.type="button";copy.className="copy-log";copy.textContent="⧉";copy.title="Copy full log record";copy.setAttribute("aria-label","Copy full log record");copy.onclick=()=>copyLogRecord(String(raw));
  const time=document.createElement("span");time.className="log-time";
  const timestamp=record&&record.timestamp?new Date(record.timestamp):null;
  time.textContent=timestamp&&!Number.isNaN(timestamp.getTime())?timestamp.toLocaleTimeString():"—";
  const badge=document.createElement("span");badge.className="log-level";badge.textContent=record&&record.level?String(record.level).toUpperCase():"RAW";
  const main=document.createElement("div");main.className="log-entry-main";
  const subsystem=document.createElement("span");subsystem.className="log-subsystem";subsystem.textContent=record&&record.subsystem?String(record.subsystem):"";
  const event=document.createElement("span");event.className="log-event";event.textContent=record&&record.event?String(record.event):String(raw).slice(0,280);
  main.append(subsystem,event);head.append(time,badge,main,copy);row.append(head);
  if(record){const detail=document.createElement("details");detail.className="log-detail";const summary=document.createElement("summary");summary.textContent="Record details";const body=document.createElement("div");body.className="log-detail-body";body.textContent=JSON.stringify(record,null,2);detail.append(summary,body);row.append(detail)}
  else if(String(raw).length>280){const detail=document.createElement("details");detail.className="log-detail";const summary=document.createElement("summary");summary.textContent="Full line";const body=document.createElement("div");body.className="log-detail-body";body.textContent=String(raw);detail.append(summary,body);row.append(detail)}
  box.append(row);
 }
 if(pinned)box.scrollTop=box.scrollHeight;
}
async function loadSelectedLog(){
 const file=$("logFileSelect").value;
 if(!file){selectedLogLines=[];$("logActiveName").textContent="No structured log files found";$("logMeta").textContent="";renderLogEntries([]);return}
 selectedLog=file;
 try{
  const d=await(await api(logRequestUrl(file))).json();
  selectedLogLines=Array.isArray(d.lines)?d.lines:[];
  $("logActiveName").textContent=d.file||file;
  $("logMeta").textContent=(d.truncated?"Showing latest records · ":"")+String(selectedLogLines.length)+" records";
  renderLogEntries(selectedLogLines);
 }catch(e){if(!String(e.message).includes("Session expired"))toast(e.message)}
}
async function loadLogs(){
 if(logsLoading)return;
 logsLoading=true;
 try{
  const d=await(await api("/api/log-files")).json();
  logFiles=Array.isArray(d.files)?d.files:[];
  const select=$("logFileSelect"),previous=selectedLog||select.value;
  select.replaceChildren();
  if(!logFiles.length){const option=document.createElement("option");option.value="";option.textContent="No structured logs found";select.append(option);selectedLog="";await loadSelectedLog();logsLastLoaded=Date.now();return}
  const groups=new Map();
  for(const file of logFiles){
   const slash=file.path.lastIndexOf("/"),folder=slash>=0?file.path.slice(0,slash):"root";
   if(!groups.has(folder))groups.set(folder,[]);
   groups.get(folder).push(file);
  }
  for(const [folder,items] of groups){
   const group=document.createElement("optgroup");group.label=folder;
   for(const file of items){const option=document.createElement("option");option.value=file.path;option.textContent=file.path.slice(file.path.lastIndexOf("/")+1)+" · "+formatBytes(file.size);group.append(option)}
   select.append(group);
  }
  select.value=logFiles.some(file=>file.path===previous)?previous:logFiles[0].path;
  selectedLog=select.value;
  await loadSelectedLog();
  logsLastLoaded=Date.now();
 }catch(e){if(!String(e.message).includes("Session expired"))toast(e.message)}
 finally{logsLoading=false}
}
$("logFileSelect").addEventListener("change",()=>{selectedLog=$("logFileSelect").value;loadSelectedLog()});

const aiContextDefinitions=[
 ["conversationHistory","Conversation history","Send recent turns so the model can understand follow-ups and references."],
 ["socialMemory","Social memory","Send relevant saved facts, relationship context and contextual reminders. Does not include encrypted player profiles."],
 ["gameContext","Game state","Send the bounded game-mode, dimension, online-player and fresh observation context."],
 ["capabilities","Minecraft capabilities","Send available gameplay tool names and schemas. Turning this off also hides action tools from the model."],
 ["botAffect","Bot affect state","Send the bot's lightweight simulated interaction/curiosity state."]
];
let aiContextSettings={conversationHistory:true,socialMemory:true,gameContext:true,capabilities:true,botAffect:true,playerProfile:false};
let aiContextLoaded=false;
let aiContextLoadPromise=null;
function renderAiContextSettings(){
 const grid=$("aiContextGrid");if(!grid)return;grid.replaceChildren();
 for(const [key,title,description] of aiContextDefinitions){
  const card=document.createElement("article");card.className="tool-card"+(aiContextSettings[key]?"":" tool-disabled");
  const top=document.createElement("div");top.className="tool-card-top";
  const heading=document.createElement("strong");heading.className="tool-name";heading.textContent=title;
  const toggle=document.createElement("button");toggle.type="button";toggle.className="tool-toggle "+(aiContextSettings[key]?"on":"off");
  toggle.textContent=aiContextSettings[key]?"Enabled":"Disabled";toggle.setAttribute("aria-pressed",String(Boolean(aiContextSettings[key])));
  toggle.onclick=()=>setAiContextSetting(key,!aiContextSettings[key]);
  top.append(heading,toggle);
  const detail=document.createElement("p");detail.textContent=description;detail.className="tool-description";
  card.append(top,detail);grid.append(card);
 }
 const profileCard=document.createElement("article");profileCard.className="tool-card tool-disabled";
 const profileTop=document.createElement("div");profileTop.className="tool-card-top";
 const profileTitle=document.createElement("strong");profileTitle.className="tool-name";profileTitle.textContent="Player profile payload";
 const profileState=document.createElement("span");profileState.className="tool-badge read";profileState.textContent="Always OFF";
 profileTop.append(profileTitle,profileState);
 const profileDescription=document.createElement("p");profileDescription.className="tool-description";profileDescription.textContent="The profile builder and encrypted storage continue independently. Profile contents are not sent with player chat, and this switch cannot be enabled.";
 profileCard.append(profileTop,profileDescription);grid.append(profileCard);
}
async function loadAiContextSettings(force=false){
 if(aiContextLoadPromise)return aiContextLoadPromise;
 if(aiContextLoaded&&!force){renderAiContextSettings();return}
 aiContextLoadPromise=(async()=>{
  try{
   const data=await(await api("/api/ai-context")).json();
   aiContextSettings={...data.settings,playerProfile:false};aiContextLoaded=true;renderAiContextSettings();
  }catch(error){toast(error.message)}
  finally{aiContextLoadPromise=null}
 })();
 return aiContextLoadPromise;
}
async function setAiContextSetting(key,enabled){
 try{
  const response=await(await api("/api/ai-context",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({key,enabled})})).json();
  aiContextSettings={...response.settings,playerProfile:false};renderAiContextSettings();
  toast((aiContextDefinitions.find(item=>item[0]===key)||[key])[1]+" "+(enabled?"enabled":"disabled"));
 }catch(error){toast(error.message);await loadAiContextSettings(true)}
}
$("aiContextRefresh").onclick=()=>loadAiContextSettings(true);

function toolCategory(name){
 if(["inspect_world","list_players","inspect_inventory","locate_player","find_nearby_blocks","server_command_suggestions"].includes(name))return"World & inspection";
 if(["navigate_to","follow_me","stop_following_me","look_at_me"].includes(name))return"Movement";
 if(["run_server_command","build_blocks"].includes(name))return"Server actions";
 return"Chat & social";
}
function toolLabel(name){return String(name||"").replace(/_/g," ").replace(/\b[a-z]/g,m=>m.toUpperCase())}
function renderTools(){
 const grid=$("toolGrid");grid.replaceChildren();
 const query=$("toolSearch").value.trim().toLowerCase();
 const filtered=toolCatalog.filter(tool=>(tool.name+" "+tool.description+" "+toolCategory(tool.name)+" "+(tool.access||"public")).toLowerCase().includes(query));
 const enabledCount=toolCatalog.filter(tool=>tool.enabled).length;
 $("toolCount").textContent=String(enabledCount)+" / "+String(toolCatalog.length)+" enabled";
 $("toolEnableAll").disabled=enabledCount===toolCatalog.length;
 $("toolDisableAll").disabled=enabledCount===0;
 if(!filtered.length){const empty=document.createElement("div");empty.className="tool-empty";empty.textContent=toolCatalog.length?"No tools match this search.":"No tools are available.";grid.append(empty);return}
 for(const tool of filtered){
  const card=document.createElement("article");card.className="tool-card"+(tool.enabled?"":" tool-disabled");
  const top=document.createElement("div");top.className="tool-card-top";
  const open=document.createElement("button");open.type="button";open.className="tool-open";
  const title=document.createElement("code");title.className="tool-name";title.textContent=tool.name;open.append(title);
  open.onclick=()=>openToolPage(tool.name);
  const badge=document.createElement("span");badge.className="tool-badge "+(tool.readOnly?"read":"action");badge.textContent=tool.readOnly?"Read-only":"Action";
  const toggle=document.createElement("button");toggle.type="button";toggle.className="tool-toggle "+(tool.enabled?"on":"off");
  toggle.textContent=tool.enabled?"Enabled":"Disabled";
  toggle.setAttribute("aria-pressed",tool.enabled?"true":"false");
  toggle.setAttribute("aria-label",(tool.enabled?"Disable ":"Enable ")+tool.name);
  toggle.onclick=()=>setToolEnabled(tool.name,!tool.enabled);
  top.append(open,badge,toggle);
  const description=document.createElement("p");description.textContent=tool.description;
  const category=document.createElement("span");category.className="small";category.textContent=toolCategory(tool.name);
  const accessLabel=document.createElement("label");accessLabel.className="tool-access-control";
  const accessText=document.createElement("span");accessText.textContent="Access";
  const access=document.createElement("select");access.setAttribute("aria-label","Access mode for "+tool.name);
  for(const [value,label] of [["owner_only","Owner only"],["public","Public"]]){
   const option=document.createElement("option");option.value=value;option.textContent=label;access.append(option);
  }
  access.value=tool.access==="owner_only"?"owner_only":"public";
  access.addEventListener("change",()=>setToolAccess(tool.name,access.value));
  accessLabel.append(accessText,access);card.append(top,description,category,accessLabel);grid.append(card);
 }
}
async function loadTools(force=false){
 if(toolsLoadPromise)return toolsLoadPromise;
 if(toolsLoaded&&!force){renderTools();return}
 toolsLoadPromise=(async()=>{
  try{const data=await(await api("/api/tools")).json();toolCatalog=Array.isArray(data.tools)?data.tools:[];toolsLoaded=true;renderTools()}
  catch(error){if(!String(error.message).includes("Session expired"))toast(error.message)}
  finally{toolsLoadPromise=null}
 })();
 return toolsLoadPromise;
}
async function setToolEnabled(name,enabled){
 try{
  await api("/api/tools/toggle",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name,enabled})});
  const tool=toolCatalog.find(item=>item.name===name);if(tool)tool.enabled=enabled;
  renderTools();
  if(currentToolName===name)openToolPage(name,false);
  toast(name+(enabled?" enabled":" disabled"));
 }catch(error){toast(error.message);await loadTools(true)}
}
async function setToolAccess(name,access){
 const tool=toolCatalog.find(item=>item.name===name);if(!tool)return;
 if(!["owner_only","public"].includes(access)){toast("Invalid tool access mode");await loadTools(true);return}
 if(name==="run_server_command"&&access==="public"&&!confirm("Security warning: Public access lets any online player ask the bot to execute Minecraft server commands with the bot account's permissions. This may grant OP-level control if the bot is OP. Make this tool Public?")){
  renderTools();return;
 }
 try{
  await api("/api/tools/access",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name,access})});
  tool.access=access;renderTools();
  if(currentToolName===name)openToolPage(name,false);
  toast(name+" access: "+(access==="public"?"Public":"Owner only"));
 }catch(error){toast(error.message);await loadTools(true)}
}
async function setAllToolsEnabled(enabled){
 try{
  await api("/api/tools/toggle-all",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({enabled})});
  for(const tool of toolCatalog)tool.enabled=enabled;
  renderTools();
  if(currentToolName)openToolPage(currentToolName,false);
  toast(enabled?"All tools enabled":"All tools disabled");
 }catch(error){toast(error.message);await loadTools(true)}
}
$("toolEnableAll").onclick=()=>setAllToolsEnabled(true);
$("toolDisableAll").onclick=()=>setAllToolsEnabled(false);

function openToolPage(name,push=true){
 const tool=toolCatalog.find(entry=>entry.name===name);
 if(!tool){toast("Tool not found");return}
 currentView="tools";currentToolName=name;
 document.querySelectorAll(".view").forEach(x=>x.classList.toggle("hidden",x.id!=="tools"));
 document.querySelectorAll("[data-view]").forEach(x=>x.classList.toggle("active",x.dataset.view==="tools"));
 $("toolCatalogView").classList.add("hidden");$("toolDetailView").classList.remove("hidden");
 $("pageTitle").textContent=toolLabel(tool.name);$("pageSubtitle").textContent="Tools / "+toolCategory(tool.name);
 $("toolPageTitle").textContent=tool.name;
 $("toolDescription").textContent=tool.description;
 $("toolAccess").textContent=(tool.access==="owner_only"?"Owner only":"Public")+" · "+(tool.readOnly?"Read-only":"Action");
 $("toolAccess").className="tool-badge "+(tool.readOnly?"read":"action");
 $("toolHint").textContent=!tool.enabled?"Disabled in the Tools catalogue. Enable it before use.":tool.access==="owner_only"?"Only the authenticated Minecraft Owner can invoke this tool.":"Every online player can invoke this tool in chat; tool-specific safety checks still apply.";
 $("toolResultState").textContent="Not run";$("toolResult").textContent="Run the tool to see its result.";
 renderToolForm(tool);
 if(push)history.pushState({view:"tools",tool:name},"","#tools/"+encodeURIComponent(name));
}
function closeToolPage(push=true){
 currentToolName="";
 $("toolDetailView").classList.add("hidden");$("toolCatalogView").classList.remove("hidden");
 $("pageTitle").textContent="Tools";$("pageSubtitle").textContent="Dedicated pages for each Mineflayer tool";
 if(push)history.pushState({view:"tools"},"","#tools");
}

function renderDeveloperTools(){
 const grid=$("developerToolGrid");grid.replaceChildren();
 $("developerToolCount").textContent=String(developerToolCatalog.length);
 for(const tool of developerToolCatalog){
  const card=document.createElement("button");card.type="button";card.className="dev-tool-card";card.disabled=!tool.enabled;
  const top=document.createElement("div");top.className="dev-tool-card-top";
  const title=document.createElement("span");title.className="dev-tool-title";title.textContent=tool.title;
  const tag=document.createElement("span");tag.className="dev-tool-tag"+(tool.sensitive?" sensitive":"");tag.textContent=tool.sensitive?"Sensitive":tool.enabled?"Available":"Disabled";
  top.append(title,tag);
  const description=document.createElement("p");description.className="section-note";description.textContent=tool.description;
  const category=document.createElement("span");category.className="small";category.textContent=tool.category||"Utility";
  card.append(top,description,category);
  if(!tool.enabled&&tool.disabledReason){const reason=document.createElement("span");reason.className="small";reason.textContent=tool.disabledReason;card.append(reason)}
  card.onclick=()=>openDeveloperToolPage(tool.id);grid.append(card);
 }
 if(!developerToolCatalog.length){const empty=document.createElement("div");empty.className="tool-empty";empty.textContent="No developer utilities are available.";grid.append(empty)}
}
async function loadDeveloperTools(force=false){
 if(developerToolsLoadPromise)return developerToolsLoadPromise;
 if(developerToolsLoaded&&!force){renderDeveloperTools();return}
 developerToolsLoadPromise=(async()=>{
  try{
   const data=await(await api("/api/developer-tools")).json();
   developerToolCatalog=Array.isArray(data.tools)?data.tools:[];
   developerToolContext=data.context&&typeof data.context==="object"?data.context:{};
   developerToolsLoaded=true;renderDeveloperTools();
  }catch(error){if(!String(error.message).includes("Session expired"))toast(error.message)}
  finally{developerToolsLoadPromise=null}
 })();
 return developerToolsLoadPromise;
}
function makeDeveloperToolField(field){
 const wrapper=document.createElement("div");wrapper.className="dev-tool-field";
 if(field.type==="profile-player"){
  const label=document.createElement("label");label.textContent=field.label||"Player";
  const row=document.createElement("div");row.className="dev-player-row";
  const select=document.createElement("select");select.id="developerPlayerSelect";
  const placeholder=document.createElement("option");placeholder.value="";placeholder.textContent="Select a stored profile…";select.append(placeholder);
  const names=Array.isArray(developerToolContext.profilePlayers)?developerToolContext.profilePlayers:[];
  for(const name of names){const option=document.createElement("option");option.value=name;option.textContent=name;select.append(option)}
  const input=document.createElement("input");input.id="developerPlayerManual";input.type="text";input.maxLength=16;input.autocomplete="off";input.spellcheck=false;input.placeholder="Or enter username manually";
  select.addEventListener("change",()=>{input.value=select.value});
  input.addEventListener("input",()=>{if(input.value!==select.value)select.value=""});
  row.append(select,input);wrapper.append(label,row);
  const help=document.createElement("span");help.className="small";help.textContent=names.length?names.length+" stored profile(s) found for this server.":"No stored profile matched the known-player list; enter a username manually.";
  wrapper.append(help);return wrapper;
 }
 if(field.type==="checkbox"){
  const label=document.createElement("label");label.className="dev-check";
  const input=document.createElement("input");input.type="checkbox";input.id="developerArg-"+field.name;
  label.append(input,document.createTextNode(field.label||field.name));wrapper.append(label);return wrapper;
 }
 const label=document.createElement("label");label.textContent=field.label||field.name;label.htmlFor="developerArg-"+field.name;wrapper.append(label);
 let input;
 if(field.type==="select"){
  input=document.createElement("select");
  for(const item of field.options||[]){const option=document.createElement("option");option.value=item.value;option.textContent=item.label;input.append(option)}
 }else{
  input=document.createElement("input");input.type=field.type==="number"?"number":"text";
  if(field.min!==undefined)input.min=String(field.min);if(field.max!==undefined)input.max=String(field.max);
  if(field.placeholder)input.placeholder=field.placeholder;
 }
 input.id="developerArg-"+field.name;if(field.required)input.required=true;
 wrapper.append(input);return wrapper;
}
function openDeveloperToolPage(name,push=true){
 const tool=developerToolCatalog.find(entry=>entry.id===name);if(!tool){toast("Unknown code tool");return}
 currentDeveloperToolId=name;lastDeveloperToolResult=null;
 $("developerToolCatalogView").classList.add("hidden");$("developerToolDetailView").classList.remove("hidden");
 $("developerToolTitle").textContent=tool.title;$("developerToolDescription").textContent=tool.description;
 $("developerToolTag").textContent=tool.sensitive?"Sensitive data":tool.category||"Utility";
 $("developerToolTag").classList.toggle("sensitive",Boolean(tool.sensitive));
 let warning=tool.warning||"";
 if(tool.id==="decrypt-player-profiles"&&developerToolContext.profileStorage&&developerToolContext.profileStorage.keyConfiguration!=="complete"){
  warning+=(warning?"\n\n":"")+"Profile encryption keys are not fully configured in this runtime (status: "+String(developerToolContext.profileStorage.keyConfiguration||"unknown")+"). Decryption will fail until the original three keys are available.";
 }
 $("developerToolWarning").textContent=warning;$("developerToolWarning").classList.toggle("hidden",!warning);
 const server=developerToolContext.server||{};
 $("developerToolScope").textContent=server.host?("Server scope: "+server.host+":"+server.port):"";
 $("developerToolDisabled").textContent=tool.disabledReason||"";
 $("developerToolDisabled").classList.toggle("hidden",Boolean(tool.enabled)||!tool.disabledReason);
 $("developerToolForm").classList.toggle("hidden",!tool.enabled);
 $("developerToolFields").replaceChildren();
 for(const field of tool.fields||[])$("developerToolFields").append(makeDeveloperToolField(field));
 $("developerToolRun").disabled=!tool.enabled||developerToolSubmitting;
 $("developerToolRun").textContent=tool.requiresConfirmation?"Apply patch":"Run tool";
 $("developerToolResultState").textContent="Not run";$("developerToolResult").textContent="Run the selected utility to see its output.";
 $("developerToolCopy").disabled=true;$("developerToolDownload").disabled=true;
 $("pageTitle").textContent=tool.title;$("pageSubtitle").textContent=tool.script||"Repository utility";
 if(push)history.pushState({view:"developer-tools",tool:name},"","#developer-tools/"+encodeURIComponent(name));
}
function developerToolArguments(tool){
 const args={};
 for(const field of tool.fields||[]){
  if(field.type==="profile-player"){
   const manual=$("developerPlayerManual"),selected=$("developerPlayerSelect");
   args.player=(manual&&manual.value.trim())||(selected&&selected.value)||"";
  }else{
   const input=$("developerArg-"+field.name);if(!input)continue;
   if(field.type==="checkbox")args[field.name]=input.checked;
   else if(field.type==="number")args[field.name]=input.value===""?"":Number(input.value);
   else args[field.name]=input.value;
  }
 }
 return args;
}
async function runDeveloperTool(event){
 event.preventDefault();if(developerToolSubmitting)return;
 const tool=developerToolCatalog.find(entry=>entry.id===currentDeveloperToolId);if(!tool||!tool.enabled)return;
 const args=developerToolArguments(tool);
 if(tool.fields.some(field=>field.required&&(field.type==="checkbox"?!args[field.name]:!String(args[field.name]||"").trim()))){toast("Complete the required fields first");return}
 if(tool.id==="decrypt-player-profiles"&&!/^[A-Za-z0-9_]{1,16}$/.test(args.player)){toast("Enter a valid Minecraft username");return}
 developerToolSubmitting=true;lastDeveloperToolResult=null;$("developerToolCopy").disabled=true;$("developerToolDownload").disabled=true;$("developerToolRun").disabled=true;$("developerToolResultState").textContent="Running…";$("developerToolResult").textContent="The utility is running. Please keep this page open.";
 try{
  const response=await api("/api/developer-tools/execute",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:tool.id,arguments:args})});
  const data=await response.json();lastDeveloperToolResult=data.result;
  const rendered=JSON.stringify(lastDeveloperToolResult,null,2);
  $("developerToolResult").textContent=rendered;
  const code=Number.isInteger(lastDeveloperToolResult&&lastDeveloperToolResult.exitCode)?lastDeveloperToolResult.exitCode:0;
  $("developerToolResultState").textContent="Finished · exit "+code;
  $("developerToolCopy").disabled=false;$("developerToolDownload").disabled=false;
  if(code!==0)toast("Tool finished with exit code "+code);
 }catch(error){$("developerToolResult").textContent=error.message;$("developerToolResultState").textContent="Failed";toast(error.message)}
 finally{developerToolSubmitting=false;$("developerToolRun").disabled=!tool.enabled}
}
$("developerToolBack").onclick=()=>view("developer-tools");
$("developerToolForm").addEventListener("submit",runDeveloperTool);
$("developerToolCopy").onclick=async()=>{if(lastDeveloperToolResult===null)return;try{await navigator.clipboard.writeText(JSON.stringify(lastDeveloperToolResult,null,2));toast("Result copied")}catch(_){toast("Clipboard access is unavailable in this browser")}};
$("developerToolDownload").onclick=()=>{if(lastDeveloperToolResult===null)return;const blob=new Blob([JSON.stringify(lastDeveloperToolResult,null,2)+"\n"],{type:"application/json"});const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=(currentDeveloperToolId||"developer-tool-result")+".json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};

function syncRoute(){
 const raw=location.hash.replace(/^#/,"");
 if(raw.startsWith("developer-tools/")){
  if(isSectionDisabled("developer-tools")){view("developer-tools",false);return}
  const name=decodeURIComponent(raw.slice("developer-tools/".length));
  view("developer-tools",false);
  if(developerToolCatalog.length)openDeveloperToolPage(name,false);
  else loadDeveloperTools().then(()=>{if(currentView==="developer-tools")openDeveloperToolPage(name,false)});
  return;
 }
 if(raw.startsWith("tools/")){
  if(isSectionDisabled("tools")){view("tools",false);return}
  const name=decodeURIComponent(raw.slice(6));
  view("tools",false);
  if(toolCatalog.length)openToolPage(name,false);
  else loadTools().then(()=>{if(currentView==="tools")openToolPage(name,false)});
  return;
 }
 const name=raw.split("/")[0];
 if(name==="backups")name="files";if(["overview","bots","console","logs","tools","ai-context","developer-tools","packets","dashboard-settings","files"].includes(name))view(name,false);
 else view("overview",false);
}
window.addEventListener("popstate",syncRoute);
$("toolBack").onclick=()=>closeToolPage();
$("toolSearch").addEventListener("input",renderTools);
function renderToolForm(tool){
 const box=$("toolFields");box.replaceChildren();
 const schema=tool.parameters||{},properties=schema.properties||{},required=new Set(schema.required||[]);
 for(const [name,field] of Object.entries(properties)){
  const wrapper=document.createElement("div");wrapper.className="tool-field";
  const complex=field.type==="array"||field.type==="object";if(complex)wrapper.classList.add("wide");
  const label=document.createElement("label");label.textContent=name+(required.has(name)?" *":"");
  label.htmlFor="tool-param-"+name;
  let input;
  if(field.type==="array"||field.type==="object"){
   input=document.createElement("textarea");input.value=field.type==="array"?"[]":"{}";
   input.placeholder=field.type==="array"?"JSON array":"JSON object";
  }else{
   input=document.createElement("input");
   input.type=field.type==="integer"||field.type==="number"?"number":field.type==="boolean"?"checkbox":"text";
   if(field.type==="integer")input.step="1";else if(field.type==="number")input.step="any";
   if(Number.isFinite(field.minimum))input.min=String(field.minimum);
   if(Number.isFinite(field.maximum))input.max=String(field.maximum);
   if(Number.isFinite(field.minLength))input.minLength=field.minLength;
   if(Number.isFinite(field.maxLength))input.maxLength=field.maxLength;
  }
  input.id="tool-param-"+name;input.name=name;input.dataset.type=field.type||"string";
  if(field.description)input.title=field.description;
  if(required.has(name))input.required=true;
  wrapper.append(label,input);
  if(field.description){const note=document.createElement("span");note.className="small";note.textContent=field.description;wrapper.append(note)}
  box.append(wrapper);
 }
 if(!Object.keys(properties).length){const note=document.createElement("div");note.className="tool-empty wide";note.textContent="This tool has no input parameters.";box.append(note)}
 $("toolRun").disabled=!tool.enabled;
}
$("toolForm").onsubmit=async event=>{
 event.preventDefault();if(toolSubmitting||!currentToolName)return;
 const tool=toolCatalog.find(entry=>entry.name===currentToolName);if(!tool)return;
 const args={};const required=new Set((tool.parameters&&tool.parameters.required)||[]);
 try{
  for(const [name,field] of Object.entries((tool.parameters&&tool.parameters.properties)||{})){
   const input=$("tool-param-"+name);if(!input)continue;
   const type=input.dataset.type;
   if(type==="boolean"){args[name]=input.checked;continue}
   const value=input.value.trim();
   if(!value){if(required.has(name))throw new Error(name+" is required");continue}
   if(type==="integer"||type==="number"){
    const number=Number(value);if(!Number.isFinite(number)||(type==="integer"&&!Number.isInteger(number)))throw new Error(name+" must be a valid "+type);
    if((Number.isFinite(field.minimum)&&number<field.minimum)||(Number.isFinite(field.maximum)&&number>field.maximum))throw new Error(name+" is outside the permitted range");
    args[name]=number;
   }else if(type==="array"||type==="object"){
    const parsed=JSON.parse(value);if((type==="array"&&!Array.isArray(parsed))||(type==="object"&&(!parsed||Array.isArray(parsed)||typeof parsed!=="object")))throw new Error(name+" must be a JSON "+type);
    args[name]=parsed;
   }else args[name]=value;
  }
 }catch(error){toast(error.message);return}
 toolSubmitting=true;$("toolRun").disabled=true;$("toolResultState").textContent="Running…";$("toolResult").textContent="Waiting for tool result…";
 try{
  const response=await(await api("/api/tools/execute",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:currentToolName,arguments:args})})).json();
  $("toolResult").textContent=JSON.stringify(response.result,null,2);const status=response.result&&response.result.status||"completed";$("toolResultState").textContent=status;
  if(status==="owner_auth_required")toast("Authenticate as Owner in Minecraft first.");
  else toast("Tool finished: "+status);
 }catch(error){$("toolResult").textContent=error.message;$("toolResultState").textContent="Failed";toast(error.message)}
 finally{toolSubmitting=false;$("toolRun").disabled=false}
};

$("logSearch").addEventListener("input",()=>renderLogEntries(selectedLogLines));
let commandDirectoryLoaded=false;
$("toggleCommandDirectory").onclick=async()=>{
 const panel=$("commandDirectory"),open=panel.classList.contains("hidden");
 panel.classList.toggle("hidden",!open);
 $("toggleCommandDirectory").textContent=open?"All commands ▴":"All commands ▾";
 if(!open||commandDirectoryLoaded)return;
 try{
  const data=await(await api("/api/commands")).json();
  panel.replaceChildren();
  for(const entry of (Array.isArray(data.commands)?data.commands:[])){
   const button=document.createElement("button");button.type="button";button.className="command-item";
   const code=document.createElement("code");code.textContent=entry.command;
   const description=document.createElement("span");description.textContent=entry.description;
   button.append(code,description);
   button.title=entry.description;
   button.onclick=()=>{$("consoleCommand").value=entry.insert;$("consoleCommand").focus()};
   panel.append(button);
  }
  if(!panel.childElementCount){const empty=document.createElement("span");empty.className="small";empty.textContent="No command list is available";panel.append(empty)}
  commandDirectoryLoaded=true;
 }catch(error){toast(error.message)}
};

document.querySelectorAll("[data-event-filter]").forEach(b=>b.onclick=()=>{eventFilter=b.dataset.eventFilter;document.querySelectorAll("[data-event-filter]").forEach(x=>x.classList.toggle("active",x===b));loadConsole()});
$("consoleForm").onsubmit=async e=>{e.preventDefault();const command=$("consoleCommand").value.trim();if(!command)return;const button=$("consoleForm").querySelector("button");button.disabled=true;try{await api("/api/command",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({command})});$("consoleCommand").value="";await loadConsole()}catch(err){toast(err.message)}finally{button.disabled=false;$("consoleCommand").focus()}};
document.querySelectorAll("[data-command]").forEach(b=>b.onclick=()=>{$("consoleCommand").value=b.dataset.command;$("consoleCommand").focus()});
async function loadFiles(){try{const d=await(await api("/api/files")).json();fileCache=Array.isArray(d.files)?d.files:[];renderFiles()}catch(e){toast(e.message)}}
async function loadStorageStatus(){
 try{
  const data=await(await api("/api/storage/status")).json();
  const storage=data.storage||{};
  $("storageDataPath").textContent=String(storage.dataDirectory||"data")+"/";
  $("storageBotCounts").textContent=String(storage.restoredBots??0)+" / "+String(storage.configuredBots??0);
  $("storageBotFile").textContent=storage.botDefinitions&&storage.botDefinitions.exists?"Saved":"Not found";
  const state=$("storageHealthState");
  const hasErrors=Array.isArray(storage.restoreErrors)&&storage.restoreErrors.length>0;
  state.textContent=storage.writable===false?"NOT WRITABLE":hasErrors?"RESTORE WARNINGS":"WRITABLE · VOLUME NOT VERIFIED";
  state.className="storage-health-state "+(storage.writable!==false&&!hasErrors?"ok":"warn");
  const errors=$("storageRestoreErrors");
  if(hasErrors){errors.textContent=storage.restoreErrors.join("\\n");errors.classList.remove("hidden")}
  else{errors.textContent="";errors.classList.add("hidden")}
 }catch(error){$("storageHealthState").textContent="STATUS UNAVAILABLE";$("storageHealthState").className="storage-health-state warn";if(!String(error.message).includes("Session expired"))toast(error.message)}
}
function renderFiles(){const root=$("fileList");root.replaceChildren();const query=$("fileSearch").value.trim().toLowerCase();const files=fileCache.filter(f=>f.path.toLowerCase().includes(query));$("fileCount").textContent=String(files.length);if(!files.length){const empty=document.createElement("div");empty.className="muted";empty.style.padding="14px";empty.textContent=fileCache.length?"No matching files.":"No files available yet.";root.append(empty);return}const table=document.createElement("table");table.className="file-table";const thead=document.createElement("thead");thead.innerHTML="<tr><th>File</th><th>Size</th><th>Modified</th><th></th></tr>";table.append(thead);const body=document.createElement("tbody");for(const f of files){const tr=document.createElement("tr");const name=document.createElement("td");name.className="file-name";name.textContent=f.path;const size=document.createElement("td");size.className="size";size.textContent=formatBytes(f.size);const date=document.createElement("td");date.className="date";date.textContent=new Date(f.modifiedAt).toLocaleString();const action=document.createElement("td");const button=document.createElement("button");button.textContent="Download";button.onclick=()=>download("/api/download?file="+encodeURIComponent(f.path),f.path.split("/").pop());action.append(button);tr.append(name,size,date,action);body.append(tr)}table.append(body);root.append(table)}
$("fileSearch").addEventListener("input",renderFiles);
function formatBytes(n){if(n<1024)return n+" B";if(n<1048576)return(n/1024).toFixed(1)+" KB";return(n/1048576).toFixed(1)+" MB"}
async function download(url,name){const r=await api(url);const blob=await r.blob();const a=document.createElement("a");const objectUrl=URL.createObjectURL(blob);a.href=objectUrl;a.download=name||"filbot-backup.tar.gz";a.click();setTimeout(()=>URL.revokeObjectURL(objectUrl),1000)}
async function backup(){
 const scopes=Array.from(document.querySelectorAll("[data-backup-scope]:checked")).map(input=>input.value);
 if(!scopes.length){toast("Select at least one backup category");return}
 const status=$("backupStatus");if(status)status.textContent="Building archive…";
 try{await download("/api/backup?include="+encodeURIComponent(scopes.join(",")),"filbot-backup.tar.gz");if(status)status.textContent="Backup downloaded";toast("Backup downloaded")}
 catch(e){if(status)status.textContent=e.message;toast(e.message)}
}
$("refresh").onclick=refreshCurrent;$("backup2").onclick=backup;
fetch("/api/session",{credentials:"same-origin"}).then(r=>r.ok?showApp():showLogin()).catch(showLogin);
</script></body></html>`;

function createWebDashboard(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const getAiContextSettings = typeof options.getAiContextSettings === 'function'
    ? options.getAiContextSettings : () => ({ ...DEFAULT_CHAT_CONTEXT_SETTINGS, playerProfile: false });
  const onAiContextSettingChange = typeof options.onAiContextSettingChange === 'function'
    ? options.onAiContextSettingChange : null;
  const ownerAuth = options.ownerAuth;
  const dashboardBase = options.dashboardBase === true;
  const getDashboardSettings = typeof options.getDashboardSettings === 'function' ? options.getDashboardSettings : null;
  const onDashboardSettingsChange = typeof options.onDashboardSettingsChange === 'function' ? options.onDashboardSettingsChange : null;
  const botFleet = options.botFleet && typeof options.botFleet.list === 'function' ? options.botFleet : null;
  const proxyPool = options.proxyPool && typeof options.proxyPool.status === 'function' ? options.proxyPool : null;
  const onCustomPacket = typeof options.onCustomPacket === 'function' ? options.onCustomPacket : null;
  const getPacketStatus = typeof options.getPacketStatus === 'function' ? options.getPacketStatus : null;
  const onPacketPoolAction = typeof options.onPacketPoolAction === 'function' ? options.onPacketPoolAction : null;
  const getPacketPoolStatus = typeof options.getPacketPoolStatus === 'function' ? options.getPacketPoolStatus : null;
  const getPacketCatalog = typeof options.getPacketCatalog === 'function' ? options.getPacketCatalog : null;
  const getStatus = typeof options.getStatus === 'function' ? options.getStatus : () => ({});
  const getAiContextSettingsSafe = async (botId = 'primary') => {
    try {
      const value = normalizeChatContextSettings(await getAiContextSettings(botId));
      return { ...value, playerProfile: false };
    } catch (_) { return { ...DEFAULT_CHAT_CONTEXT_SETTINGS, playerProfile: false }; }
  };
  const getAmbientMotion = typeof options.getAmbientMotion === 'function' ? options.getAmbientMotion : () => null;
  const getStorageStatus = typeof options.getStorageStatus === 'function' ? options.getStorageStatus : () => ({});
  const getLogDirectory = typeof options.getLogDirectory === 'function' ? options.getLogDirectory : () => logDirectory;
  const getConsole = typeof options.getConsole === 'function' ? options.getConsole : () => ({ chat: [], logs: [] });
  const getCommands = typeof options.getCommands === 'function' ? options.getCommands : () => [];
  const getTools = typeof options.getTools === 'function' ? options.getTools : () => [];
  const getDeveloperTools = typeof options.getDeveloperTools === 'function' ? options.getDeveloperTools : () => [];
  const getDeveloperToolContext = typeof options.getDeveloperToolContext === 'function' ? options.getDeveloperToolContext : async () => ({});
  const onDeveloperTool = typeof options.onDeveloperTool === 'function' ? options.onDeveloperTool : null;
  const onTool = typeof options.onTool === 'function' ? options.onTool : null;
  const onToolToggle = typeof options.onToolToggle === 'function' ? options.onToolToggle : null;
  const onToolToggleAll = typeof options.onToolToggleAll === 'function' ? options.onToolToggleAll : null;
  const onToolAccessChange = typeof options.onToolAccessChange === 'function' ? options.onToolAccessChange : null;
  const onCommand = typeof options.onCommand === 'function' ? options.onCommand : null;
  const onPlayerAnalyzerFocus = typeof options.onPlayerAnalyzerFocus === 'function' ? options.onPlayerAnalyzerFocus : null;
  const onAmbientToggle = typeof options.onAmbientToggle === 'function' ? options.onAmbientToggle : () => false;
  const onAmbientStop = typeof options.onAmbientStop === 'function' ? options.onAmbientStop : () => {};
  const host = String(options.host || '127.0.0.1');
  const port = Number(options.port === undefined ? 8765 : options.port);
  const password = options.password === undefined ? String((options.env || process.env).FILBOT_WEB_DASHBOARD_PASSWORD || '') : String(options.password || '');
  const accessConfig = options.accessConfig || parseDashboardAccessConfig(options.env || process.env);
  const secondaryPassword = accessConfig.secondaryPassword;
  const secondaryVisitor = accessConfig.secondaryVisitor === true;
  const secondaryDisabledSections = [...accessConfig.secondaryDisabledSections];
  const isLoopbackHost = host === 'localhost' || host === '::1' || host === '::ffff:127.0.0.1' || host.startsWith('127.');
  if (password && (Buffer.byteLength(password, 'utf8') < 16 || Buffer.byteLength(password, 'utf8') > 1024)) throw new TypeError('FILBOT_WEB_DASHBOARD_PASSWORD must contain 16–1024 bytes');
  if (secondaryPassword) {
    const primaryCredential = password || String(ownerAuth && ownerAuth.snapshot && ownerAuth.snapshot().code || '');
    const primaryDigest = crypto.createHash('sha256').update(primaryCredential, 'utf8').digest();
    const secondaryDigest = crypto.createHash('sha256').update(secondaryPassword, 'utf8').digest();
    if (crypto.timingSafeEqual(primaryDigest, secondaryDigest)) {
      throw new TypeError('The secondary dashboard password must be different from the primary credential');
    }
  }
  if (!isLoopbackHost && !password) throw new TypeError('Set FILBOT_WEB_DASHBOARD_PASSWORD (at least 16 bytes) before exposing the dashboard beyond loopback');
  if (!ownerAuth || typeof ownerAuth.snapshot !== 'function') throw new TypeError('Web dashboard requires Owner authentication state');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError('Invalid web dashboard port');

  const sessions = new Map();
  const failures = new Map();
  const allowedRoots = ['logs/structured', 'data/offline-logs', 'data/ai-usage', 'data/agent-memory', 'data/player-profiles', 'data/social-memory', 'social-memory', 'data/dashboard-base', 'data/fleet', 'data/proxy-pool', 'data/ai'];
  const logDirectory = path.resolve(options.logDirectory || path.join(root, 'logs', 'structured'));
  const sessionTtlMs = 8 * 60 * 60 * 1000;
  const MAX_SESSIONS = options.maxSessions === undefined ? 4096 : options.maxSessions;
  const MAX_FAILURE_RECORDS = options.maxLoginFailureRecords === undefined ? 1024 : options.maxLoginFailureRecords;
  const FAILURE_RECORD_TTL_MS = 30 * 60 * 1000;
  if (!Number.isInteger(MAX_SESSIONS) || MAX_SESSIONS < 1 || MAX_SESSIONS > 10000 ||
      !Number.isInteger(MAX_FAILURE_RECORDS) || MAX_FAILURE_RECORDS < 1 || MAX_FAILURE_RECORDS > 4096) {
    throw new TypeError('Invalid dashboard authentication capacity limits');
  }
  const maxAttempts = 5;
  const lockoutMs = 15 * 60 * 1000;
  const backupTimeoutMs = options.backupTimeoutMs === undefined ? 120000 : options.backupTimeoutMs;
  const backupMaxBytes = options.backupMaxBytes === undefined ? 1024 * 1024 * 1024 : options.backupMaxBytes;
  const backupMaxEntries = options.backupMaxEntries === undefined ? 100000 : options.backupMaxEntries;
  const spawnBackup = typeof options.spawnBackup === 'function' ? options.spawnBackup : spawn;
  if (!Number.isInteger(backupTimeoutMs) || backupTimeoutMs < 1000 || backupTimeoutMs > 10 * 60 * 1000 ||
      !Number.isSafeInteger(backupMaxBytes) || backupMaxBytes < 1024 * 1024 || backupMaxBytes > 8 * 1024 * 1024 * 1024 ||
      !Number.isInteger(backupMaxEntries) || backupMaxEntries < 1 || backupMaxEntries > 500000) {
    throw new TypeError('Invalid dashboard backup limits');
  }
  let server = null;
  let commandInFlight = false;
  let toolInFlight = false;
  let backupInFlight = false;

  function send(res, status, body, headers = {}) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
      ...headers });
    res.end(payload);
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/gu, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
  }

  function getBotVisualState(bot) {
    const status = bot && bot.status && typeof bot.status === 'object' ? bot.status : {};
    if ((bot && bot.connected === true) || status.connected === true) return 'connected';
    const state = String((bot && bot.state) || status.state || '').toLowerCase();
    const reconnect = status.reconnect && typeof status.reconnect === 'object' ? status.reconnect : {};
    const remainingMs = reconnect.remainingMs;
    if (state === 'waiting' || (state === 'reconnecting' && typeof remainingMs === 'number' &&
        Number.isFinite(remainingMs) && remainingMs >= 0)) return 'waiting';
    if (['starting', 'connecting', 'reconnecting', 'stopping', 'retrying'].includes(state)) return 'connecting';
    return 'offline';
  }

  function getBotStateLabel(state) {
    return state === 'connected' ? 'CONNECTED' :
      state === 'waiting' ? 'WAITING TO RETRY' :
      state === 'connecting' ? 'CONNECTING' : 'OFFLINE';
  }

  function renderBotWorkspaceItems(bots, activeBotId) {
    if (!bots.length) return '<div class="feed-empty">No bot sessions configured yet.</div>';
    return bots.map(bot => {
      const id = String(bot.id || '');
      if (id !== 'primary' && !/^bot-[a-f0-9]{12}$/u.test(id)) return '';
      const state = getBotVisualState(bot);
      const username = escapeHtml(bot.username || 'Bot');
      const serverName = escapeHtml(bot.server || 'Server unavailable');
      const label = getBotStateLabel(state);
      const title = escapeHtml((bot.username || 'Bot') + ' @ ' + (bot.server || '') + ' · ' + label);
      return '<article class="bot-workspace-item' + (id === activeBotId ? ' active' : '') + '">' +
        '<button type="button" class="bot-workspace-select" data-bot-select="' + id + '" title="' + title + '">' +
          '<i class="bot-dot ' + state + '"></i><span class="bot-workspace-meta">' +
            '<span class="bot-workspace-name">' + username + '</span>' +
            '<span class="bot-workspace-server">' + serverName + '</span>' +
            '<span class="bot-workspace-state">' + label + '</span>' +
          '</span></button>' +
        (bot.primary ? '' : '<button type="button" class="bot-remove" data-bot-remove="' + id + '" title="Stop and remove this bot" aria-label="Remove ' + username + '">×</button>') +
      '</article>';
    }).join('');
  }

  function getBotFleetCounts(bots) {
    const counts = { total: bots.length, connected: 0, connecting: 0, offline: 0 };
    for (const bot of bots) {
      const state = getBotVisualState(bot);
      counts[state === 'waiting' ? 'connecting' : state] += 1;
    }
    return counts;
  }

  function renderOverviewBotItems(bots, activeBotId) {
    if (!bots.length) return '<div class="feed-empty">No bot sessions configured yet.</div>';
    return bots.map(bot => {
      const id = String(bot.id || '');
      if (id !== 'primary' && !/^bot-[a-f0-9]{12}$/u.test(id)) return '';
      const state = getBotVisualState(bot);
      const username = escapeHtml((bot.primary ? 'PRIMARY · ' : '') + (bot.username || id));
      const serverName = escapeHtml(bot.server || 'Server unavailable');
      const label = getBotStateLabel(state);
      return '<button type="button" class="overview-bot-card ' + state + (id === activeBotId ? ' active' : '') +
        '" data-overview-bot="' + id + '" title="Switch workspace to ' + escapeHtml(bot.username || id) + ' · ' + serverName + '">' +
        '<i class="bot-dot ' + state + '"></i><span class="overview-bot-copy">' +
          '<span class="overview-bot-name">' + username + '</span>' +
          '<span class="overview-bot-server">' + serverName + '</span>' +
        '</span><span class="overview-bot-state">' + label + '</span></button>';
    }).join('');
  }

  function renderDashboardPage(req) {
    const session = currentSession(req);
    let bots = [];
    let rendered = false;
    let activeBotId = 'primary';
    const botsAllowed = session && !(session.account === 'secondary' && secondaryDisabledSections.includes('bots'));
    if (botsAllowed && botFleet) {
      let primaryStatus = {};
      try { primaryStatus = getStatus('primary') || {}; } catch (_) {}
      try {
        bots = botFleet.list(primaryStatus);
        if (!Array.isArray(bots)) bots = [];
        const first = bots.find(bot => !bot.primary) || bots[0];
        if (first && first.id) activeBotId = String(first.id);
        rendered = true;
      } catch (_) {
        bots = [];
      }
    }
    const bootstrap = JSON.stringify({ rendered, bots, activeBotId })
      .replace(/</gu, '\\u003c')
      .replace(/&/gu, '\\u0026');
    const counts = getBotFleetCounts(bots);
    return PAGE
      .replace('<!--BOT_WORKSPACE_ITEMS-->', renderBotWorkspaceItems(bots, activeBotId))
      .replace('<!--OVERVIEW_BOT_ITEMS-->', renderOverviewBotItems(bots, activeBotId))
      .replace('<span id="botsHeaderCount" class="count">0</span>', '<span id="botsHeaderCount" class="count">' + bots.length + '</span>')
      .replace('<span class="count" id="overviewBotCount">0</span>', '<span class="count" id="overviewBotCount">' + bots.length + '</span>')
      .replace('id="fleetTotal">0</div>', 'id="fleetTotal">' + counts.total + '</div>')
      .replace('id="fleetConnected">0</div>', 'id="fleetConnected">' + counts.connected + '</div>')
      .replace('id="fleetConnecting">0</div>', 'id="fleetConnecting">' + counts.connecting + '</div>')
      .replace('id="fleetOffline">0</div>', 'id="fleetOffline">' + counts.offline + '</div>')
      .replace('__DASHBOARD_BOOTSTRAP__', bootstrap);
  }

  function cookieToken(req) {
    const cookie = String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('filbot_session='));
    return cookie ? cookie.slice('filbot_session='.length) : '';
  }
  function createSessionToken() {
    return crypto.randomBytes(32).toString('base64url');
  }
  function pruneExpiredSessions(now = Date.now()) {
    for (const [token, session] of sessions) {
      if (!session || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= now) sessions.delete(token);
    }
  }
  function currentSession(req) {
    const token = cookieToken(req);
    if (!token) return null;
    const now = Date.now();
    const session = sessions.get(token);
    if (!session || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= now) {
      sessions.delete(token);
      return null;
    }
    const refreshed = { ...session, expiresAt: now + sessionTtlMs };
    sessions.delete(token);
    sessions.set(token, refreshed);
    return refreshed;
  }
  function authenticated(req) {
    return Boolean(currentSession(req));
  }
  function clearSession(req, res) {
    sessions.delete(cookieToken(req));
    const secure = (req.socket && req.socket.encrypted === true) || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
    res.setHeader('set-cookie', 'filbot_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' + (secure ? '; Secure' : ''));
  }
  function safeEqualCredential(value, expected) {
    const candidateDigest = crypto.createHash('sha256').update(value, 'utf8').digest();
    const expectedDigest = crypto.createHash('sha256').update(expected || '', 'utf8').digest();
    return crypto.timingSafeEqual(candidateDigest, expectedDigest);
  }
  function resolveCredentialAccount(value) {
    if (typeof value !== 'string' || value.length === 0 || Buffer.byteLength(value, 'utf8') > 1024) return null;
    const primaryCredential = password || String(ownerAuth.snapshot().code || '');
    const validPrimary = Boolean(password) || /^\d{6}$/u.test(primaryCredential);
    const primaryMatches = validPrimary && safeEqualCredential(value, primaryCredential);
    const secondaryMatches = Boolean(secondaryPassword) && safeEqualCredential(value, secondaryPassword);
    if (secondaryMatches) return { account: 'secondary', visitor: secondaryVisitor };
    if (primaryMatches) return { account: 'primary', visitor: false };
    return null;
  }
  async function bodyJson(req, maxLength = 4096) {
    let raw = '';
    let totalBytes = 0;
    for await (const chunk of req) {
      totalBytes += chunk.length;
      if (totalBytes > maxLength) throw new Error('Request body too large');
      raw += chunk.toString('utf8');
    }
    try { return JSON.parse(raw || '{}'); } catch (_) { throw new Error('Invalid JSON body'); }
  }
  function clientKey(req) {
    // Loopback binding is the default. Do not trust forwarded IP headers.
    if (typeof options.loginClientKey === 'function') {
      const key = options.loginClientKey(req);
      return String(key || 'unknown').slice(0, 80);
    }
    return String(req.socket.remoteAddress || 'unknown').slice(0, 80);
  }
  function pruneLoginFailures(now = Date.now()) {
    for (const [key, record] of failures) {
      if (!record || !Number.isSafeInteger(record.lastAttemptAt) ||
          (record.blockedUntil <= now && now - record.lastAttemptAt > FAILURE_RECORD_TTL_MS)) {
        failures.delete(key);
      }
    }
    while (failures.size > MAX_FAILURE_RECORDS) failures.delete(failures.keys().next().value);
  }
  function isSensitiveRuntimePath(relative) {
    const normalized = String(relative || '').replace(/\\/gu, '/').toLowerCase();
    const parts = normalized.split('/');
    const name = parts.at(-1) || '';
    if (parts.some(part => part === 'secrets' || part === 'credentials') || name === '.env' || name.startsWith('.env.')) return true;
    if (name === 'auth-data.json' || name.startsWith('auth-data.json.') ||
        name === 'owner-auth.json' || name === 'token-store.json' ||
        name === 'credentials.json' || name === 'secrets.json') return true;
    if (/\\.(?:pem|key|p12|pfx|crt|cer)$/u.test(name) ||
        /(?:^|[-_.])(secret|credential|private-key|api-key|access-token|refresh-token)(?:[-_.]|$)/u.test(name)) return true;
    return false;
  }
  async function walkFiles(relativeRoot, output, maxFiles = 1000) {
    const absolute = path.join(root, relativeRoot);
    let entries;
    try { entries = await fs.readdir(absolute, { withFileTypes: true }); } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (output.length >= maxFiles) return;
      if (entry.isSymbolicLink()) continue;
      const relative = path.posix.join(relativeRoot, entry.name);
      if (isSensitiveRuntimePath(relative)) continue;
      const full = path.join(root, relative);
      if (entry.isDirectory()) await walkFiles(relative, output, maxFiles);
      else if (entry.isFile()) {
        const stat = await fs.stat(full);
        output.push({ path: relative, size: stat.size, modifiedAt: stat.mtime.toISOString() });
      }
    }
  }
  async function resolveAllowedFile(relative) {
    if (typeof relative !== 'string' || relative.length > 512 || relative.includes('\\') || relative.includes('\0')) return null;
    const normalized = path.posix.normalize(relative).replace(/^\.\//, '');
    if (normalized !== relative || normalized.startsWith('../') || path.posix.isAbsolute(normalized) || isSensitiveRuntimePath(normalized)) return null;
    const permittedRoots = dataRoots();
    const allowed = permittedRoots.some(base => normalized.startsWith(base + '/'));
    if (!allowed) return null;
    const absolute = path.resolve(root, normalized);
    if (!absolute.startsWith(root + path.sep)) return null;
    let cursor = root;
    const segments = normalized.split('/');
    for (let index = 0; index < segments.length; index += 1) {
      cursor = path.join(cursor, segments[index]);
      const segmentStat = await fs.lstat(cursor).catch(() => null);
      if (!segmentStat || segmentStat.isSymbolicLink()) return null;
      if (index < segments.length - 1 && !segmentStat.isDirectory()) return null;
      if (index === segments.length - 1 && !segmentStat.isFile()) return null;
    }
    const stat = await fs.stat(absolute);
    const allowedRoot = permittedRoots.find(base => normalized.startsWith(base + '/'));
    const realRoot = await fs.realpath(path.join(root, allowedRoot));
    const realFile = await fs.realpath(absolute);
    if (!realFile.startsWith(realRoot + path.sep)) return null;
    return { absolute: realFile, stat };
  }
  function dataRoots() {
    const configured = path.relative(root, logDirectory);
    const insideRoot = configured && configured !== '.' && !path.isAbsolute(configured) &&
      configured !== '..' && !configured.startsWith('..' + path.sep);
    return [...new Set([...allowedRoots, ...(insideRoot ? [configured.split(path.sep).join('/')] : [])])];
  }
  async function walkStructuredLogs(directory = logDirectory, relative = '', output = [], depth = 0) {
    if (output.length >= 500 || depth > 10 || directory === path.parse(directory).root) return output;
    let entries;
    try {
      const directoryStat = await fs.lstat(directory);
      if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) return output;
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) { if (error.code === 'ENOENT') return output; throw error; }
    for (const entry of entries) {
      if (output.length >= 500) break;
      if (entry.isSymbolicLink()) continue;
      const childRelative = relative ? path.posix.join(relative, entry.name) : entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await walkStructuredLogs(full, childRelative, output, depth + 1);
      else if (entry.isFile() && /\.jsonl(?:\.gz)?$/u.test(entry.name)) {
        const stat = await fs.lstat(full);
        if (stat.isFile() && stat.nlink === 1) output.push({ path: childRelative, size: stat.size, modifiedAt: stat.mtime.toISOString() });
      }
    }
    return output;
  }
  async function resolveStructuredLog(relative, directory = logDirectory) {
    if (typeof relative !== 'string' || relative.length > 512 || relative.includes('\\') || relative.includes('\0')) return null;
    const normalized = path.posix.normalize(relative);
    if (!normalized || normalized !== relative || normalized.startsWith('../') || path.posix.isAbsolute(normalized) ||
        !/\.jsonl(?:\.gz)?$/u.test(normalized) || directory === path.parse(directory).root) return null;
    const rootStat = await fs.lstat(directory).catch(() => null);
    if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) return null;
    let cursor = directory;
    const segments = normalized.split('/');
    for (let index = 0; index < segments.length; index += 1) {
      cursor = path.join(cursor, segments[index]);
      const segmentStat = await fs.lstat(cursor).catch(() => null);
      if (!segmentStat || segmentStat.isSymbolicLink()) return null;
      if (index < segments.length - 1 && !segmentStat.isDirectory()) return null;
      if (index === segments.length - 1 && (!segmentStat.isFile() || segmentStat.nlink !== 1)) return null;
    }
    const realRoot = await fs.realpath(directory);
    const realFile = await fs.realpath(cursor);
    if (!realFile.startsWith(realRoot + path.sep)) return null;
    return { absolute: realFile, stat: await fs.stat(realFile) };
  }
  async function readStructuredLog(relative, directory = logDirectory) {
    const file = await resolveStructuredLog(relative, directory);
    if (!file) return null;
    const maxReadBytes = 2 * 1024 * 1024;
    let contents = '';
    if (relative.endsWith('.gz')) {
      if (file.stat.size > 20 * 1024 * 1024) return { error: 'Compressed log exceeds the 20 MB viewer limit.' };
      const compressed = await fs.readFile(file.absolute);
      const expanded = zlib.gunzipSync(compressed, { maxOutputLength: 20 * 1024 * 1024 });
      contents = expanded.toString('utf8');
      if (Buffer.byteLength(contents, 'utf8') > maxReadBytes) contents = contents.slice(-maxReadBytes);
    } else {
      const handle = await fs.open(file.absolute, 'r');
      try {
        const start = Math.max(0, file.stat.size - maxReadBytes);
        const buffer = Buffer.alloc(file.stat.size - start);
        await handle.read(buffer, 0, buffer.length, start);
        contents = buffer.toString('utf8');
        if (start > 0) { const firstNewline = contents.indexOf('\n'); contents = firstNewline >= 0 ? contents.slice(firstNewline + 1) : ''; }
      } finally { await handle.close(); }
    }
    const lines = contents.split(/\r?\n/u).filter(Boolean).slice(-500).map(line =>
      line.replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '').replace(/[\u0000-\u0008\u000b\u000c-\u001f\u007f]/gu, '').slice(0, 6000));
    return { file: relative, lines, truncated: file.stat.size > maxReadBytes };
  }

  async function collectBackupEntries(directory, relativeDirectory, state, depth = 0) {
    if (depth > 32) throw Object.assign(new Error('Backup directory nesting exceeds the safety limit'), { code: 'DASHBOARD_BACKUP_TOO_LARGE' });
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      state.entries += 1;
      if (state.entries > backupMaxEntries) {
        throw Object.assign(new Error('Backup exceeds the configured file-count safety limit'), { code: 'DASHBOARD_BACKUP_TOO_LARGE' });
      }
      if (entry.isSymbolicLink()) continue;
      const full = path.join(directory, entry.name);
      const relative = path.posix.join(relativeDirectory, entry.name);
      if (isSensitiveRuntimePath(relative)) continue;
      const stat = await fs.lstat(full);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        state.paths.push(relative);
        await collectBackupEntries(full, relative, state, depth + 1);
      } else if (stat.isFile() && stat.nlink === 1) {
        state.bytes += stat.size;
        if (state.bytes > backupMaxBytes) {
          throw Object.assign(new Error('Backup exceeds the configured size safety limit'), { code: 'DASHBOARD_BACKUP_TOO_LARGE' });
        }
        state.paths.push(relative);
      }
    }
  }

  async function createBackup(res, searchParams = new URLSearchParams()) {
    const backupScopeRoots = {
      dashboard: ['data/dashboard-base', 'data/ai'],
      bots: ['data/fleet'],
      proxy: ['data/proxy-pool'],
      logs: dataRoots().filter(value => value === 'logs/structured' || value === path.relative(root, logDirectory).split(path.sep).join('/')),
      offline: ['data/offline-logs'],
      ai: ['data/ai-usage', 'data/agent-memory'],
      profiles: ['data/player-profiles', 'data/social-memory', 'social-memory']
    };
    const rawScopes = searchParams.get('include');
    let selectedRoots;
    if (rawScopes === null || rawScopes.trim() === '') {
      selectedRoots = dataRoots();
    } else {
      const scopes = [...new Set(rawScopes.split(',').map(value => value.trim()).filter(Boolean))];
      if (!scopes.length || scopes.some(scope => !Object.hasOwn(backupScopeRoots, scope))) {
        return send(res, 400, { error: 'Choose one or more valid backup categories' });
      }
      selectedRoots = [...new Set(scopes.flatMap(scope => backupScopeRoots[scope]))];
    }
    if (backupInFlight) return send(res, 429, { error: 'Another backup is already running' }, { 'retry-after': '5' });
    backupInFlight = true;
    let tempDir = null;
    let child = null;
    let timeout = null;
    let forceKillTimer = null;
    let timedOut = false;
    let disconnected = false;
    let stderr = '';
    const onResponseClose = () => {
      if (res.writableEnded) return;
      disconnected = true;
      if (child && child.exitCode === null) {
        try { child.kill('SIGTERM'); } catch (_) {}
        forceKillTimer = setTimeout(() => {
          if (child && child.exitCode === null) { try { child.kill('SIGKILL'); } catch (_) {} }
        }, 2000);
        if (forceKillTimer.unref) forceKillTimer.unref();
      }
    };
    res.once('close', onResponseClose);
    const cleanup = async () => {
      if (!tempDir) return;
      const directory = tempDir;
      tempDir = null;
      await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    };
    try {
      const totals = { bytes: 0, entries: 0, paths: [] };
      for (const relative of selectedRoots) {
        const stat = await fs.lstat(path.join(root, relative)).catch(() => null);
        if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) continue;
        totals.paths.push(relative);
        await collectBackupEntries(path.join(root, relative), relative, totals);
        if (disconnected) return;
      }
      if (!totals.paths.length) {
        return send(res, 404, { error: 'No backup data is available yet' });
      }
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-backup-'));
      const archive = path.join(tempDir, 'filbot-backup.tar.gz');
      const fileList = path.join(tempDir, 'backup-files.nul');
      await fs.writeFile(fileList, Buffer.from(totals.paths.map(value => value + '\0').join(''), 'utf8'), { mode: 0o600 });
      // Never let tar recursively follow a directory or include hard links
      // that point outside the approved data roots. Every permitted entry is
      // explicitly listed using NUL delimiters (filenames may contain newlines).
      child = spawnBackup('tar', ['-czf', archive, '--null', '--no-recursion', '--files-from', fileList], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
      if (child.stderr) child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
      const outcome = await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          if (timeout) clearTimeout(timeout);
          timeout = null;
          if (forceKillTimer) clearTimeout(forceKillTimer);
          forceKillTimer = null;
          child.removeListener('error', onError);
          child.removeListener('close', onClose);
          if (error) reject(error); else resolve(value);
        };
        const onError = error => finish(error);
        const onClose = (code, signal) => finish(null, { code, signal });
        child.once('error', onError);
        child.once('close', onClose);
        timeout = setTimeout(() => {
          timedOut = true;
          try { child.kill('SIGTERM'); } catch (_) {}
          forceKillTimer = setTimeout(() => {
            if (child && child.exitCode === null) { try { child.kill('SIGKILL'); } catch (_) {} }
          }, 2000);
          if (forceKillTimer.unref) forceKillTimer.unref();
        }, backupTimeoutMs);
        if (timeout.unref) timeout.unref();
      });
      if (disconnected) return;
      if (timedOut) return send(res, 504, { error: 'Backup timed out and the archive process was stopped' });
      if (outcome.code !== 0) return send(res, 500, { error: 'Backup failed: ' + stderr.slice(0, 300) });
      const stat = await fs.stat(archive);
      if (stat.size > backupMaxBytes) return send(res, 413, { error: 'Generated backup exceeds the configured size limit' });
      res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': stat.size,
        'content-disposition': 'attachment; filename="filbot-backup.tar.gz"', 'cache-control': 'no-store',
        'x-content-type-options': 'nosniff' });
      const stream = require('node:fs').createReadStream(archive);
      await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          stream.removeListener('error', onError);
          res.removeListener('finish', onFinish);
          res.removeListener('close', onClose);
          if (error) reject(error); else resolve();
        };
        const onError = error => finish(error);
        const onFinish = () => finish();
        const onClose = () => {
          if (!res.writableFinished) finish(new Error('Backup download connection closed before completion'));
        };
        stream.once('error', onError);
        res.once('finish', onFinish);
        res.once('close', onClose);
        stream.pipe(res);
      });
    } catch (error) {
      if (!disconnected) {
        const status = error && error.code === 'DASHBOARD_BACKUP_TOO_LARGE' ? 413 : 500;
        if (!res.headersSent && !res.destroyed) send(res, status, { error: status === 413 ? error.message : 'Could not create or stream the backup archive' });
        else if (!res.destroyed) res.destroy();
      }
    } finally {
      if (timeout) clearTimeout(timeout);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (child && child.exitCode === null) {
        try { child.kill('SIGTERM'); } catch (_) {}
      }
      res.removeListener('close', onResponseClose);
      await cleanup();
      backupInFlight = false;
    }
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const isUnsafeMethod = !['GET', 'HEAD', 'OPTIONS'].includes(String(req.method || 'GET').toUpperCase());
    if (isUnsafeMethod) {
      if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return send(res, 403, { error: 'Cross-site request rejected' });
      const origin = req.headers.origin;
      if (origin) {
        let originUrl;
        try { originUrl = new URL(origin); } catch (_) { return send(res, 403, { error: 'Invalid request origin' }); }
        if (originUrl.host.toLowerCase() !== String(req.headers.host || '').toLowerCase() || !['http:', 'https:'].includes(originUrl.protocol)) return send(res, 403, { error: 'Cross-origin request rejected' });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/login/mode') {
      return send(res, 200, { mode: password ? 'dashboard_password' : 'temporary_owner_code' });
    }
    if (req.method === 'GET' && url.pathname === '/assets/filbot-mascot.webp') {
      try {
        const mascot = await fs.readFile(path.join(__dirname, '..', '..', 'assets', 'filbot-mascot.webp'));
        res.writeHead(200, {
          'content-type': 'image/webp',
          'cache-control': 'public, max-age=86400',
          'x-content-type-options': 'nosniff'
        });
        res.end(mascot);
        return;
      } catch (_) {
        return send(res, 404, { error: 'FILbot mascot asset not found' });
      }
    }
    if (req.method === 'GET' && url.pathname === '/assets/koxxh-logo.webp') {
      try {
        const logo = await fs.readFile(path.join(__dirname, '..', '..', 'assets', 'koxxh-logo.webp'));
        res.writeHead(200, {
          'content-type': 'image/webp',
          'cache-control': 'public, max-age=86400',
          'x-content-type-options': 'nosniff'
        });
        res.end(logo);
        return;
      } catch (_) {
        return send(res, 404, { error: 'Logo not found' });
      }
    }
    if (req.method === 'GET' && ['/assets/koxxh-logo.png', '/assets/koxxh-logo.svg'].includes(url.pathname)) {
      res.writeHead(302, { location: '/assets/koxxh-logo.webp', 'cache-control': 'no-store' });
      res.end();
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') return send(res, 200, renderDashboardPage(req));
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const now = Date.now();
      pruneExpiredSessions(now);
      pruneLoginFailures(now);
      if (sessions.size >= MAX_SESSIONS) return send(res, 503, { error: 'Dashboard session capacity is full; try again shortly' });
      const key = clientKey(req);
      const record = failures.get(key) || { attempts: 0, blockedUntil: 0, lastAttemptAt: now };
      if (record.blockedUntil > now) {
        console.info('[FILbot dashboard auth] POST /api/login result=rate_limited');
        return send(res, 429, { error: 'Too many failed attempts. Try again later.' }, { 'x-filbot-auth-result': 'rate_limited' });
      }
      let body;
      try { body = await bodyJson(req); } catch (error) {
        console.info('[FILbot dashboard auth] POST /api/login result=malformed_request');
        return send(res, 400, { error: error.message }, { 'x-filbot-auth-result': 'malformed_request' });
      }
      const credential = typeof body.credential === 'string' ? body.credential : String(body.code || '');
      const account = resolveCredentialAccount(credential);
      if (!account) {
        record.attempts += 1;
        record.lastAttemptAt = now;
        if (record.attempts >= maxAttempts) { record.attempts = 0; record.blockedUntil = now + lockoutMs; }
        failures.delete(key);
        if (failures.size >= MAX_FAILURE_RECORDS) failures.delete(failures.keys().next().value);
        failures.set(key, record);
        console.warn('[FILbot dashboard auth] POST /api/login result=credential_rejected');
        return send(res, 401, { error: record.blockedUntil ? 'Five attempts failed. Locked for 15 minutes.' : (password ? 'Invalid dashboard password. Check FILBOT_WEB_DASHBOARD_PASSWORD in the deployment environment.' : 'Invalid temporary Owner code. Check the code printed in the dashboard startup log.') }, { 'x-filbot-auth-result': 'rejected' });
      }
      failures.delete(key);
      const token = createSessionToken();
      sessions.set(token, { expiresAt: now + sessionTtlMs, account: account.account, visitor: account.visitor });
      const secure = (req.socket && req.socket.encrypted === true) || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
      console.info('[FILbot dashboard auth] POST /api/login result=accepted account=' + account.account + ' visitor=' + String(account.visitor) + ' cookie_secure=' + String(secure));
      return send(res, 200, { ok: true }, {
        'set-cookie': 'filbot_session=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + Math.floor(sessionTtlMs / 1000) + (secure ? '; Secure' : ''),
        'x-filbot-auth-result': 'accepted'
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/session') {
      const token = cookieToken(req);
      const session = currentSession(req);
      if (session) {
        console.info('[FILbot dashboard auth] GET /api/session result=valid account=' + session.account);
        return send(res, 200, {
          ok: true,
          dashboardBase,
          account: session.account,
          visitor: session.visitor === true,
          disabledSections: session.account === 'secondary' ? secondaryDisabledSections : [],
          sectionMessages: session.account === 'secondary' ? accessConfig.secondarySectionMessages : {},
          defaultSectionMessage: accessConfig.secondarySectionMessage
        }, { 'x-filbot-auth-result': 'valid' });
      }
      const reason = token ? 'invalid_cookie' : 'missing_cookie';
      console.warn('[FILbot dashboard auth] GET /api/session result=' + reason);
      return send(res, 401, { error: 'Authentication required' }, { 'x-filbot-auth-result': reason });
    }
    if (req.method === 'POST' && url.pathname === '/api/logout') {
      clearSession(req, res); return send(res, 200, { ok: true });
    }
    const session = currentSession(req);
    if (!session) return send(res, 401, { error: 'Authentication required' });
    const botId = String(req.headers['x-filbot-active-bot'] || url.searchParams.get('bot') || 'primary');
    if (!/^(?:primary|bot-[a-f0-9]{12})$/u.test(botId)) return send(res, 400, { error: 'Invalid bot session identifier' });
    const section = sectionForApiPath(url.pathname);
    if (session.account === 'secondary' && section && secondaryDisabledSections.includes(section)) {
      return send(res, 403, {
        error: sectionMessageFor(accessConfig, section),
        code: 'SECTION_DISABLED',
        section
      });
    }
    if (session.account === 'secondary' && botId !== 'primary' && secondaryDisabledSections.includes('bots')) {
      return send(res, 403, {
        error: sectionMessageFor(accessConfig, 'bots'),
        code: 'SECTION_DISABLED',
        section: 'bots'
      });
    }
    if (session.visitor === true && (isUnsafeMethod || url.pathname === '/api/backup')) {
      return send(res, 403, {
        error: 'Visitor mode is read-only. This account can view data but cannot perform actions.',
        code: 'VISITOR_READ_ONLY'
      });
    }
    const primaryOnlyRoutes = [
      '/api/player-analyzer-focus', '/api/ambient', '/api/ambient/stop'
    ];
    if (botId !== 'primary' && primaryOnlyRoutes.some(route =>
      url.pathname === route || url.pathname.startsWith(route + '/')
    )) {
      return send(res, 409, { error: 'This dashboard workspace belongs to the primary bot session' });
    }
    if (req.method === 'GET' && url.pathname === '/api/dashboard-settings') {
      if (!dashboardBase || !getDashboardSettings) return send(res, 404, { error: 'Dashboard-first settings are unavailable' });
      try { return send(res, 200, { settings: await getDashboardSettings() }); }
      catch (error) { return send(res, 500, { error: 'Could not load dashboard settings: ' + String(error && error.message || 'unknown error').slice(0, 180) }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/dashboard-settings') {
      if (!dashboardBase || !onDashboardSettingsChange || !getDashboardSettings) return send(res, 404, { error: 'Dashboard-first settings are unavailable' });
      let body;
      try { body = await bodyJson(req, 32 * 1024); } catch (error) { return send(res, 400, { error: error.message }); }
      try {
        await onDashboardSettingsChange(body);
        return send(res, 200, { ok: true, settings: await getDashboardSettings() });
      } catch (error) {
        return send(res, 400, { error: String(error && error.message || 'Invalid dashboard settings').slice(0, 240) });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/bots') {
      if (!botFleet) return send(res, 503, { error: 'Bot session manager is unavailable' });
      let primaryStatus = {};
      try { primaryStatus = getStatus('primary') || {}; } catch (_) {}
      const bots = botFleet.list(primaryStatus);
      const requestedActiveBotId = String(req.headers['x-filbot-active-bot'] || 'primary');
      const activeId = bots.some(bot => bot.id === requestedActiveBotId)
        ? requestedActiveBotId : ((bots.find(bot => !bot.primary) || bots[0] || {}).id || 'primary');
      return send(res, 200, {
        bots,
        counts: getBotFleetCounts(bots),
        rendered: {
          workspaceHtml: renderBotWorkspaceItems(bots, activeId),
          overviewHtml: renderOverviewBotItems(bots, activeId)
        }
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/bots') {
      if (!botFleet) return send(res, 503, { error: 'Bot session manager is unavailable' });
      let body;
      try { body = await bodyJson(req, 16 * 1024); } catch (error) { return send(res, 400, { error: error.message }); }
      try {
        const bot = botFleet.addBot(body);
        return send(res, 201, { ok: true, bot });
      } catch (error) {
        return send(res, 400, { error: String(error && error.message || 'Could not add bot').slice(0, 240) });
      }
    }
    const botUpdate = /^\/api\/bots\/(bot-[a-f0-9]{12})$/u.exec(url.pathname);
    if (req.method === 'PATCH' && botUpdate) {
      if (!botFleet || typeof botFleet.updateBot !== 'function') return send(res, 503, { error: 'Bot reconfiguration is unavailable' });
      let body;
      try { body = await bodyJson(req, 16 * 1024); } catch (error) { return send(res, 400, { error: error.message }); }
      try {
        const bot = await botFleet.updateBot(botUpdate[1], body);
        return send(res, 200, { ok: true, bot });
      } catch (error) {
        return send(res, 400, { error: String(error && error.message || 'Could not update bot').slice(0, 240) });
      }
    }
    const botDelete = /^\/api\/bots\/(bot-[a-f0-9]{12})$/u.exec(url.pathname);
    if (req.method === 'DELETE' && botDelete) {
      if (!botFleet) return send(res, 503, { error: 'Bot session manager is unavailable' });
      try { return send(res, 200, await botFleet.removeBot(botDelete[1])); }
      catch (error) { return send(res, 400, { error: String(error && error.message || 'Could not remove bot').slice(0, 240) }); }
    }
    if (url.pathname.startsWith('/api/proxy-pool')) {
      if (!proxyPool) return send(res, 503, { error: 'Proxy Pool service is unavailable' });
      if (req.method === 'GET' && url.pathname === '/api/proxy-pool/status') {
        return send(res, 200, { status: proxyPool.dashboardStatus() });
      }
      if (req.method === 'GET' && url.pathname === '/api/proxy-pool/progress') {
        return send(res, 200, { progress: proxyPool.progress() });
      }
      if (req.method === 'GET' && url.pathname === '/api/proxy-pool/proxies') {
        try {
          const page = Number(url.searchParams.get('page') || 1);
          const limit = Number(url.searchParams.get('limit') || 50);
          return send(res, 200, proxyPool.listProxies({ page, limit }));
        } catch (error) {
          return send(res, 400, { error: String(error && error.message || 'Invalid proxy inventory page').slice(0, 200) });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy-pool/config') {
        let body;
        try { body = await bodyJson(req, 32 * 1024); } catch (error) { return send(res, 400, { error: error.message }); }
        try {
          proxyPool.updateSettings(body);
          return send(res, 200, { ok: true, status: proxyPool.dashboardStatus() });
        } catch (error) {
          return send(res, 400, { error: String(error && error.message || 'Proxy Pool configuration failed').slice(0, 400) });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy-pool/pull') {
        try {
          const result = await proxyPool.pull();
          return send(res, 200, { ok: true, result, status: proxyPool.dashboardStatus() });
        } catch (error) {
          return send(res, 400, { error: String(error && error.message || 'Proxy repository pull failed').slice(0, 500), status: proxyPool.dashboardStatus() });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy-pool/test') {
        try {
          const result = await proxyPool.test();
          const { results: _details, ...summary } = result;
          return send(res, 200, { ok: true, result: summary, status: proxyPool.dashboardStatus() });
        } catch (error) {
          return send(res, 400, { error: String(error && error.message || 'Proxy testing failed').slice(0, 500), status: proxyPool.dashboardStatus() });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy-pool/clear-invalid') {
        try {
          const result = await proxyPool.clearInvalid();
          return send(res, 200, { ok: true, result, status: proxyPool.dashboardStatus() });
        } catch (error) {
          return send(res, 400, { error: String(error && error.message || 'Could not clear invalid proxies').slice(0, 400), status: proxyPool.dashboardStatus() });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy-pool/clear') {
        try {
          const result = await proxyPool.clearAll();
          return send(res, 200, { ok: true, result, status: proxyPool.dashboardStatus() });
        } catch (error) {
          return send(res, 400, { error: String(error && error.message || 'Could not clear Proxy Pool').slice(0, 400), status: proxyPool.dashboardStatus() });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy-pool/auto-setup') {
        let body = {};
        try { body = await bodyJson(req, 4096); } catch (error) { return send(res, 400, { error: error.message }); }
        if (typeof body.enabled !== 'boolean') return send(res, 400, { error: 'Auto Setup enabled must be a boolean' });
        try {
          await proxyPool.setAutoSetup(body.enabled);
          return send(res, 200, { ok: true, status: proxyPool.dashboardStatus() });
        } catch (error) {
          return send(res, 400, { error: String(error && error.message || 'Could not change Auto Setup').slice(0, 400) });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy-pool/start') {
        try {
          await proxyPool.start();
          return send(res, 200, { ok: true, status: proxyPool.dashboardStatus() });
        } catch (error) {
          return send(res, 400, { error: String(error && error.message || 'Could not start Proxy Pool').slice(0, 500), status: proxyPool.dashboardStatus() });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy-pool/stop') {
        try {
          await proxyPool.stop();
          return send(res, 200, { ok: true, status: proxyPool.dashboardStatus() });
        } catch (error) {
          return send(res, 400, { error: String(error && error.message || 'Could not stop Proxy Pool').slice(0, 500), status: proxyPool.dashboardStatus() });
        }
      }
      return send(res, 404, { error: 'Unknown Proxy Pool endpoint' });
    }
    if (req.method === 'GET' && url.pathname === '/api/packet/catalog') {
      if (!getPacketCatalog) return send(res, 503, { error: 'Protocol packet catalog is unavailable' });
      const stage = String(url.searchParams.get('stage') || 'auto').toLowerCase();
      if (!['auto', 'login', 'configuration', 'play'].includes(stage)) return send(res, 400, { error: 'Invalid protocol state' });
      try { return send(res, 200, await getPacketCatalog(botId, stage)); }
      catch (error) { return send(res, 400, { error: String(error && error.message || 'Could not load protocol packet catalog').slice(0, 240) }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/packet/status') {
      if (!getPacketStatus) return send(res, 503, { error: 'Custom packet sender is unavailable' });
      try { return send(res, 200, { status: await getPacketStatus(botId) }); }
      catch (error) { return send(res, 400, { error: String(error && error.message || 'Could not read packet status').slice(0, 240) }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/packet/pool/status') {
      if (!getPacketPoolStatus) return send(res, 503, { error: 'Packet Worker Pool is unavailable' });
      try { return send(res, 200, { status: await getPacketPoolStatus() }); }
      catch (error) { return send(res, 400, { error: String(error && error.message || 'Could not read Worker Pool status').slice(0, 240) }); }
    }
    const packetPoolAction = /^\/api\/packet\/pool\/(start|stop)$/u.exec(url.pathname);
    if (req.method === 'POST' && packetPoolAction) {
      if (!onPacketPoolAction || !getPacketPoolStatus) return send(res, 503, { error: 'Packet Worker Pool is unavailable' });
      let body = {};
      if (packetPoolAction[1] !== 'stop') {
        try { body = await bodyJson(req, 28 * 1024 * 1024); } catch (error) { return send(res, 400, { error: error.message }); }
      }
      try {
        const result = await onPacketPoolAction(packetPoolAction[1], body);
        return send(res, 200, { ok: true, result, status: await getPacketPoolStatus() });
      } catch (error) {
        return send(res, 400, { error: String(error && error.message || 'Packet Worker Pool action failed').slice(0, 240) });
      }
    }
    const packetAction = /^\/api\/packet\/(send|start|stop)$/u.exec(url.pathname);
    if (req.method === 'POST' && packetAction) {
      if (!onCustomPacket) return send(res, 503, { error: 'Custom packet sender is unavailable' });
      let body = {};
      if (packetAction[1] !== 'stop') {
        try { body = await bodyJson(req, 28 * 1024 * 1024); } catch (error) { return send(res, 400, { error: error.message }); }
      }
      try {
        const result = await onCustomPacket(packetAction[1], body, botId);
        return send(res, 200, { ok: true, result, status: await getPacketStatus(botId) });
      } catch (error) {
        return send(res, 400, { error: String(error && error.message || 'Custom packet action failed').slice(0, 240) });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/ai-context') {
      return send(res, 200, { settings: await getAiContextSettingsSafe(botId) });
    }
    if (req.method === 'POST' && url.pathname === '/api/ai-context') {
      if (!onAiContextSettingChange) return send(res, 503, { error: 'AI context settings are read-only' });
      let body;
      try { body = await bodyJson(req); } catch (error) { return send(res, 400, { error: error.message }); }
      if (typeof body.key !== 'string' || !CHAT_CONTEXT_SETTING_KEYS.includes(body.key) || typeof body.enabled !== 'boolean') {
        return send(res, 400, { error: 'A known AI context key and boolean enabled value are required' });
      }
      try {
        await onAiContextSettingChange({ key: body.key, enabled: body.enabled }, botId);
        return send(res, 200, { ok: true, settings: await getAiContextSettingsSafe(botId) });
      } catch (error) {
        return send(res, 400, { error: 'Could not save AI context setting: ' + String(error && error.message || 'unknown error').slice(0, 200) });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      let snapshot = {};
      try { snapshot = getStatus(botId) || {}; } catch (_) {}
      let ambient = null;
      if (botId === 'primary') { try { ambient = getAmbientMotion() || null; } catch (_) {} }
      return send(res, 200, { ...snapshot, ambient });
    }
    if (req.method === 'GET' && url.pathname === '/api/console') {
      let snapshot = {};
      try { snapshot = getConsole(botId) || {}; } catch (_) {}
      const safeLines = value => Array.isArray(value) ? value.slice(-700).map(line => String(line).replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '').slice(0, 2000)) : [];
      return send(res, 200, { chat: safeLines(snapshot.chat), logs: safeLines(snapshot.logs) });
    }
    if (req.method === 'GET' && url.pathname === '/api/log-files') {
      let directory = logDirectory;
      try { directory = path.resolve(getLogDirectory(botId) || logDirectory); } catch (_) {}
      if (!directory.startsWith(root + path.sep)) directory = logDirectory;
      const files = await walkStructuredLogs(directory);
      files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
      return send(res, 200, { files });
    }
    if (req.method === 'GET' && url.pathname === '/api/log-file') {
      let directory = logDirectory;
      try { directory = path.resolve(getLogDirectory(botId) || logDirectory); } catch (_) {}
      if (!directory.startsWith(root + path.sep)) directory = logDirectory;
      const file = await readStructuredLog(url.searchParams.get('file'), directory);
      if (!file) return send(res, 404, { error: 'Structured log not found or not permitted' });
      if (file.error) return send(res, 413, { error: file.error });
      return send(res, 200, file);
    }
    if (req.method === 'GET' && url.pathname === '/api/commands') {
      let commands = [];
      try { commands = getCommands() || []; } catch (_) {}
      const safe = Array.isArray(commands) ? commands.slice(0, 100).map(item => ({
        command: String(item && item.command || '').slice(0, 120),
        description: String(item && item.description || '').slice(0, 240),
        insert: String(item && item.insert || '').slice(0, 120)
      })).filter(item => item.command && item.insert) : [];
      return send(res, 200, { commands: safe });
    }
    if (req.method === 'GET' && url.pathname === '/api/tools') {
      let tools = [];
      try { tools = await getTools(botId) || []; } catch (_) {}
      const safe = Array.isArray(tools) ? tools.slice(0, 64).map(item => {
        const definition = item && item.function ? item.function : item;
        const name = String(definition && definition.name || '');
        if (!/^[a-z][a-z0-9_]{1,63}$/u.test(name)) return null;
        const parameters = definition && definition.parameters && typeof definition.parameters === 'object'
          ? definition.parameters : { type: 'object', properties: {}, required: [], additionalProperties: false };
        return {
          name,
          description: String(definition && definition.description || '').slice(0, 1000),
          parameters,
          readOnly: item && item.readOnly === true,
          enabled: !item || item.enabled !== false,
          access: item && item.access === 'owner_only' ? 'owner_only' : 'public'
        };
      }).filter(Boolean) : [];
      return send(res, 200, { tools: safe });
    }
    if (req.method === 'GET' && url.pathname === '/api/developer-tools') {
      let tools = [];
      try { tools = await getDeveloperTools(botId) || []; } catch (_) {}
      const allowedTypes = new Set(['text', 'number', 'select', 'checkbox', 'profile-player']);
      const safe = Array.isArray(tools) ? tools.slice(0, 40).map(item => {
        const id = String(item && item.id || '');
        if (!/^[a-z][a-z0-9-]{1,63}$/u.test(id)) return null;
        const fields = Array.isArray(item.fields) ? item.fields.slice(0, 12).map(field => {
          if (!field || !/^[a-z][a-zA-Z0-9]{0,39}$/u.test(String(field.name || '')) || !allowedTypes.has(field.type)) return null;
          const options = Array.isArray(field.options) ? field.options.slice(0, 24).map(option => ({
            value: String(option && option.value || '').slice(0, 80),
            label: String(option && option.label || '').slice(0, 120)
          })) : [];
          return {
            name: String(field.name).slice(0, 40),
            label: String(field.label || field.name).slice(0, 120),
            type: field.type,
            required: field.required === true,
            placeholder: String(field.placeholder || '').slice(0, 160),
            min: Number.isFinite(field.min) ? field.min : undefined,
            max: Number.isFinite(field.max) ? field.max : undefined,
            options
          };
        }).filter(Boolean) : [];
        return {
          id,
          title: String(item.title || id).slice(0, 120),
          script: String(item.script || '').slice(0, 120),
          category: String(item.category || 'Utility').slice(0, 80),
          description: String(item.description || '').slice(0, 1000),
          warning: String(item.warning || '').slice(0, 1000),
          disabledReason: String(item.disabledReason || '').slice(0, 500),
          enabled: item.enabled === true,
          sensitive: item.sensitive === true,
          requiresConfirmation: item.requiresConfirmation === true,
          fields
        };
      }).filter(Boolean) : [];
      let context = {};
      try { context = await getDeveloperToolContext(botId) || {}; } catch (_) {}
      const profilePlayers = Array.isArray(context.profilePlayers)
        ? [...new Set(context.profilePlayers.filter(name => typeof name === 'string' && /^[A-Za-z0-9_]{1,16}$/u.test(name)).map(name => name.toLowerCase()))].slice(0, 1000)
        : [];
      const serverHost = context.server && typeof context.server.host === 'string' && context.server.host.length <= 253
        ? context.server.host : '';
      const serverPort = context.server && Number.isInteger(context.server.port) && context.server.port >= 1 && context.server.port <= 65535
        ? context.server.port : null;
      const profileStorage = context.profileStorage && typeof context.profileStorage === 'object' ? {
        enabled: context.profileStorage.enabled === true,
        keyConfiguration: String(context.profileStorage.keyConfiguration || '').slice(0, 40)
      } : null;
      return send(res, 200, { tools: safe, context: { server: { host: serverHost, port: serverPort }, profilePlayers, profileStorage } });
    }
    if (req.method === 'POST' && url.pathname === '/api/developer-tools/execute') {
      if (!onDeveloperTool) return send(res, 503, { error: 'Developer tools are unavailable' });
      if (toolInFlight || commandInFlight) return send(res, 429, { error: 'Another operator action is still running' });
      let body;
      try { body = await bodyJson(req, 64 * 1024); } catch (error) { return send(res, 400, { error: error.message }); }
      const name = typeof body.name === 'string' ? body.name : '';
      const args = body.arguments === undefined ? {} : body.arguments;
      if (!/^[a-z][a-z0-9-]{1,63}$/u.test(name) || !args || typeof args !== 'object' || Array.isArray(args)) {
        return send(res, 400, { error: 'A valid developer tool name and object arguments are required' });
      }
      let available = [];
      try { available = await getDeveloperTools(botId) || []; } catch (_) {}
      const known = Array.isArray(available) && available.some(item => item && item.id === name && item.enabled === true);
      if (!known) return send(res, 404, { error: 'Unknown or disabled developer tool' });
      toolInFlight = true;
      try {
        const result = await onDeveloperTool({ name, arguments: args }, botId);
        return send(res, 200, { ok: true, result: result === undefined ? null : result });
      } catch (error) {
        return send(res, 400, { error: 'Developer tool failed: ' + String(error && error.message || 'unknown error').slice(0, 240) });
      } finally {
        toolInFlight = false;
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/tools/toggle') {
      if (!onToolToggle) return send(res, 503, { error: 'Tool controls are unavailable' });
      if (toolInFlight || commandInFlight) return send(res, 429, { error: 'Another operator action is still running' });
      let body;
      try { body = await bodyJson(req, 2048); } catch (error) { return send(res, 400, { error: error.message }); }
      const name = typeof body.name === 'string' ? body.name : '';
      if (!/^[a-z][a-z0-9_]{1,63}$/u.test(name) || typeof body.enabled !== 'boolean') {
        return send(res, 400, { error: 'A valid tool name and boolean enabled value are required' });
      }
      let available = [];
      try { available = await getTools(botId) || []; } catch (_) {}
      const known = Array.isArray(available) && available.some(item => {
        const definition = item && item.function ? item.function : item;
        return definition && definition.name === name;
      });
      if (!known) return send(res, 404, { error: 'Unknown tool' });
      toolInFlight = true;
      try {
        const enabled = await onToolToggle({ name, enabled: body.enabled }, botId);
        if (enabled !== true) return send(res, 409, { error: 'Tool state could not be changed' });
        return send(res, 200, { ok: true, name, enabled: body.enabled });
      } catch (_) {
        return send(res, 400, { error: 'Tool state change failed' });
      } finally { toolInFlight = false; }
    }
    if (req.method === 'POST' && url.pathname === '/api/tools/access') {
      if (!onToolAccessChange) return send(res, 503, { error: 'Tool access controls are unavailable' });
      if (toolInFlight || commandInFlight) return send(res, 429, { error: 'Another operator action is still running' });
      let body;
      try { body = await bodyJson(req, 2048); } catch (error) { return send(res, 400, { error: error.message }); }
      const name = typeof body.name === 'string' ? body.name : '';
      const access = body.access;
      if (!/^[a-z][a-z0-9_]{1,63}$/u.test(name) || !['owner_only', 'public'].includes(access)) {
        return send(res, 400, { error: 'A valid tool name and access mode (owner_only or public) are required' });
      }
      let available = [];
      try { available = await getTools(botId) || []; } catch (_) {}
      const known = Array.isArray(available) && available.some(item => {
        const definition = item && item.function ? item.function : item;
        return definition && definition.name === name;
      });
      if (!known) return send(res, 404, { error: 'Unknown tool' });
      toolInFlight = true;
      try {
        const changed = await onToolAccessChange({ name, access }, botId);
        if (changed !== true) return send(res, 409, { error: 'Tool access mode could not be changed' });
        return send(res, 200, { ok: true, name, access });
      } catch (_) {
        return send(res, 400, { error: 'Tool access mode change failed' });
      } finally { toolInFlight = false; }
    }
    if (req.method === 'POST' && url.pathname === '/api/tools/toggle-all') {
      if (!onToolToggleAll) return send(res, 503, { error: 'Tool controls are unavailable' });
      if (toolInFlight || commandInFlight) return send(res, 429, { error: 'Another operator action is still running' });
      let body;
      try { body = await bodyJson(req, 2048); } catch (error) { return send(res, 400, { error: error.message }); }
      if (typeof body.enabled !== 'boolean') return send(res, 400, { error: 'enabled must be boolean' });
      toolInFlight = true;
      try {
        const changed = await onToolToggleAll(body.enabled, botId);
        if (changed !== true) return send(res, 409, { error: 'Tool states could not be changed' });
        return send(res, 200, { ok: true, enabled: body.enabled });
      } catch (_) {
        return send(res, 400, { error: 'Tool state change failed' });
      } finally { toolInFlight = false; }
    }
    if (req.method === 'POST' && url.pathname === '/api/tools/execute') {
      if (!onTool) return send(res, 503, { error: 'Tool execution is unavailable' });
      if (toolInFlight || commandInFlight) return send(res, 429, { error: 'Another operator action is still running' });
      let body;
      try { body = await bodyJson(req, 64 * 1024); } catch (error) { return send(res, 400, { error: error.message }); }
      const name = typeof body.name === 'string' ? body.name : '';
      const args = body.arguments === undefined ? {} : body.arguments;
      if (!/^[a-z][a-z0-9_]{1,63}$/u.test(name) || !args || typeof args !== 'object' || Array.isArray(args)) {
        return send(res, 400, { error: 'A valid tool name and object arguments are required' });
      }
      let available = [];
      try { available = await getTools(botId) || []; } catch (_) {}
      const entry = Array.isArray(available) ? available.find(item => {
        const definition = item && item.function ? item.function : item;
        return definition && definition.name === name;
      }) : null;
      if (!entry) return send(res, 404, { error: 'Unknown tool' });
      if (entry.enabled === false) return send(res, 409, { error: 'Tool is disabled' });
      toolInFlight = true;
      try {
        const result = await onTool({ name, arguments: args }, botId);
        return send(res, 200, { ok: true, result: result === undefined ? null : result });
      } catch (error) {
        return send(res, 400, { error: 'Tool failed: ' + String(error && error.message || 'unknown error').slice(0, 240) });
      } finally {
        toolInFlight = false;
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/command') {
      if (!onCommand) return send(res, 503, { error: 'Remote command execution is unavailable' });
      if (commandInFlight || toolInFlight) return send(res, 429, { error: 'Another operator action is still running' });
      let body;
      try { body = await bodyJson(req); } catch (error) { return send(res, 400, { error: error.message }); }
      const command = typeof body.command === 'string' ? body.command.trim() : '';
      if (!command || command.length > 1024 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(command)) return send(res, 400, { error: 'Command must be 1–1024 characters without control characters' });
      commandInFlight = true;
      try { await onCommand(command, botId); return send(res, 202, { ok: true }); }
      catch (error) { return send(res, 400, { error: 'Command failed: ' + String(error && error.message || 'unknown error').slice(0, 240) }); }
      finally { commandInFlight = false; }
    }
    if (req.method === 'POST' && url.pathname === '/api/player-analyzer-focus') {
      if (!onPlayerAnalyzerFocus) return send(res, 503, { error: 'Player Analyzer Full Focus control is unavailable' });
      if (commandInFlight || toolInFlight) return send(res, 429, { error: 'Another operator action is still running' });
      let body;
      try { body = await bodyJson(req); } catch (error) { return send(res, 400, { error: error.message }); }
      if (typeof body.enabled !== 'boolean') return send(res, 400, { error: 'enabled must be a boolean' });
      commandInFlight = true;
      try {
        const state = await onPlayerAnalyzerFocus(body.enabled);
        const enabled = state && typeof state.enabled === 'boolean' ? state.enabled : body.enabled;
        return send(res, 200, { ok: true, enabled });
      } catch (error) {
        return send(res, 400, { error: 'Player Analyzer Full Focus failed: ' + String(error && error.message || 'unknown error').slice(0, 240) });
      } finally { commandInFlight = false; }
    }
    if (req.method === 'POST' && url.pathname === '/api/ambient') {
      let body;
      try { body = await bodyJson(req); } catch (error) { return send(res, 400, { error: error.message }); }
      if (typeof body.enabled !== 'boolean') return send(res, 400, { error: 'enabled must be boolean' });
      let result = false;
      try { result = onAmbientToggle(body.enabled) === true; } catch (_) {}
      return send(res, 200, { enabled: result });
    }
    if (req.method === 'POST' && url.pathname === '/api/ambient/stop') {
      try { onAmbientStop(); } catch (_) {}
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/storage/status') {
      let status = {};
      try { status = getStorageStatus() || {}; } catch (_) {}
      return send(res, 200, { storage: status });
    }
    if (req.method === 'GET' && url.pathname === '/api/files') {
      const files = [];
      for (const relative of dataRoots()) await walkFiles(relative, files);
      files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
      return send(res, 200, { files: files.slice(0, 1000) });
    }
    if (req.method === 'GET' && url.pathname === '/api/download') {
      const file = await resolveAllowedFile(url.searchParams.get('file'));
      if (!file) return send(res, 404, { error: 'File not found or not permitted' });
      res.writeHead(200, { 'content-type': 'application/octet-stream',
        'content-length': file.stat.size, 'content-disposition': 'attachment; filename="' + path.basename(file.absolute).replace(/["\\\r\n]/g, '_') + '"',
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return require('node:fs').createReadStream(file.absolute).pipe(res);
    }
    if (req.method === 'GET' && url.pathname === '/api/backup') return createBackup(res, url.searchParams);
    return send(res, 404, { error: 'Not found' });
  }

  async function start() {
    if (server) return server.address();
    server = http.createServer((req, res) => {
      handler(req, res).catch(() => { if (!res.headersSent) send(res, 500, { error: 'Internal dashboard error' }); else res.destroy(); });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => { server.removeListener('error', reject); resolve(); });
    });
    return server.address();
  }
  async function close() {
    if (!server) return false;
    const current = server; server = null; sessions.clear(); failures.clear();
    await new Promise(resolve => current.close(() => resolve()));
    return true;
  }
  return Object.freeze({ start, close, address: () => server ? server.address() : null });
}

module.exports = { createWebDashboard };
