/* Caxenlo PRO ULTRA MAX (iOS Native ARM64 .ipa Bridge)
   4 Native C++20 ARM64 NEON+DotProd Engines (Lazy SMP 6T, Hash up to 1024MB, True Ponder < 1ms stop):
   1. Co Tuong / Co The: Official Pikafish (50.3MB Master NNUE) + ChessDB 3700+ (0ms parallel)
   2. Co Up (Jieqi):     Maskfish Pro (HNN + Threat Features) / 1-tap AB-JChess (NNUE) + Auto-Handoff to Pikafish at 0 hidden!
   3. Co Caro (15x15):   Rapfi 250615 ARM64 (Full NNUE 6T) + Vietnamese CaroRules.ts Guard */
(function () {
  "use strict";
  if (typeof window !== "undefined") {
    if (window.__CT_CAXENLO_IOS__) return;
    /* Keep OAuth / Zalo login pages 100% untouched; only mount HUD on cotuong.zagoo.vn */
    if (window.location && window.location.hostname && window.location.hostname.indexOf("zagoo.vn") === -1) return;
  }

  var PIECE_NAME = ["", "Tướng", "Sĩ", "Tượng", "Xe", "Pháo", "Mã", "Tốt"];
  var CLIENT_TO_KIND = [7, 2, 3, 6, 5, 4, 1];
  var FEN_CH = ["", "k", "a", "b", "r", "c", "n", "p", "", "K", "A", "B", "R", "C", "N", "P"];
  var UCI_RE = /^[a-i][0-9][a-i][0-9]$/;
  var MOVE_SCORE_RE = /\bscore\s+(cp|mate)\s+(-?\d+)/;
  var MOVE_DEPTH_RE = /\bdepth\s+(\d+)/;
  var MOVE_SELDEPTH_RE = /\bseldepth\s+(\d+)/;
  var MOVE_NODES_RE = /\bnodes\s+(\d+)/;
  var MOVE_NPS_RE = /\bnps\s+(\d+)/;
  var MOVE_MPV_RE = /\bmultipv\s+(\d+)/;
  var MOVE_PV_RE = /\bpv\s+([a-i][0-9][a-i][0-9])/;
  var RAPFI_MV_RE = /^(\d+),(\d+)$/;
  var RAPFI_MSG_RE = /Depth\s+(\d+)(?:-\d+)?\s*\|\s*Eval\s+([^\s|]+)/;
  var KNIGHT_D = [[-2, -1, -1, 0], [-2, 1, -1, 0], [2, -1, 1, 0], [2, 1, 1, 0], [-1, -2, 0, -1], [1, -2, 0, -1], [-1, 2, 0, 1], [1, 2, 0, 1]];
  var ORTHO_D = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  var CARO_DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];

  function kindOf(v) { return v === 0 ? 0 : (v >= 9 ? v - 8 : v); }

  function eloConfig(elo, isCaro) {
    if (elo >= 3500) return { pfDepth: 0, rapfiDepth: 64, band: 0, temp: 1 };
    if (elo >= 3100) return { pfDepth: 16, rapfiDepth: 14, band: 12, temp: 8 };
    if (elo >= 2800) return { pfDepth: 12, rapfiDepth: 10, band: 24, temp: 16 };
    if (elo >= 2400) return { pfDepth: 9, rapfiDepth: 7, band: 45, temp: 28 };
    if (elo >= 2000) return { pfDepth: 6, rapfiDepth: 5, band: 80, temp: 50 };
    if (elo >= 1600) return { pfDepth: 4, rapfiDepth: 3, band: 140, temp: 85 };
    return { pfDepth: 2, rapfiDepth: 2, band: 240, temp: 150 };
  }

  function pickMoveByElo(candidates, elo, isCaro) {
    if (!candidates || !candidates.length) return null;
    var cfgE = eloConfig(elo, isCaro);
    if (elo >= 3500 || candidates.length === 1) return candidates[0];
    var best = candidates[0];
    if (elo >= 1800 && best.score > 40000) return best;
    var pool = [], weights = [], wSum = 0;
    for (var i = 0; i < candidates.length && i < 6; i++) {
      var c = candidates[i];
      if (best.score > -35000 && c.score < -35000) continue;
      var diff = best.score - c.score;
      if (diff <= cfgE.band) {
        var w = Math.exp(-diff / cfgE.temp);
        pool.push(c); weights.push(w); wSum += w;
      }
    }
    if (!pool.length) return best;
    var r = Math.random() * wSum, acc = 0;
    for (var j = 0; j < pool.length; j++) {
      acc += weights[j];
      if (r <= acc) return pool[j];
    }
    return pool[0];
  }

  /* ================= FEN, JIEQI FEN, CARO RULES, CLOCK, & CHESSDB ================= */
  function boardToFen(board, sideChar) {
    var rows = [];
    for (var r = 0; r < 10; r++) {
      var s = "", emp = 0;
      for (var c = 0; c < 9; c++) {
        var v = board[r * 9 + c] | 0;
        if (v === 0) emp++;
        else {
          if (emp > 0) { s += emp; emp = 0; }
          s += FEN_CH[v] || "";
        }
      }
      if (emp > 0) s += emp;
      rows.push(s);
    }
    return rows.join("/") + " " + (sideChar === "b" ? "b" : "w") + " - - 0 1";
  }

  /* Exact Maskfish Pro & AB-JChess Jieqi FEN (X/x = unflipped pieces, urn R2A2C2P5N2B2r2a2c2p5n2b2 or "-") */
  function boardToJieqiFen(board, mys, cap0, cap1) {
    if (!board || board.length !== 90) return null;
    var rows = [];
    var seen0 = [0, 0, 0, 0, 0, 0, 0, 0], seen1 = [0, 0, 0, 0, 0, 0, 0, 0];
    var hid0 = 0, hid1 = 0, k0 = 0, k1 = 0;
    for (var r = 0; r < 10; r++) {
      var s = "", emp = 0;
      for (var c = 0; c < 9; c++) {
        var idx = r * 9 + c, v = board[idx] | 0;
        if (v === 0) { emp++; continue; }
        if (emp > 0) { s += emp; emp = 0; }
        var isH = mys && mys[idx] === 1;
        var side = v >= 9 ? 0 : 1, k = v >= 9 ? v - 8 : v;
        if (k === 1) { if (side === 0) k0++; else k1++; }
        if (isH && k !== 1) {
          s += (side === 0 ? "X" : "x");
          if (side === 0) hid0++; else hid1++;
        } else {
          s += FEN_CH[v] || "";
          if (side === 0) seen0[k]++; else seen1[k]++;
        }
      }
      if (emp > 0) s += emp;
      rows.push(s);
    }
    if (k0 !== 1 || k1 !== 1) return null;
    if (cap1) {
      for (var ck1 in cap1) {
        var p1 = parseInt(ck1, 10);
        if (p1 > 0) { var kk1 = kindOf(p1); if (kk1 >= 2 && kk1 <= 7) seen0[kk1] += (cap1[ck1] | 0); }
      }
    }
    if (cap0) {
      for (var ck0 in cap0) {
        var p0 = parseInt(ck0, 10);
        if (p0 > 0) { var kk0 = kindOf(p0); if (kk0 >= 2 && kk0 <= 7) seen1[kk0] += (cap0[ck0] | 0); }
      }
    }
    var maxP = [0, 1, 2, 2, 2, 2, 2, 5];
    var orderK = [4, 2, 5, 7, 6, 3];
    var upCh = ["", "K", "A", "B", "R", "C", "N", "P"];
    var loCh = ["", "k", "a", "b", "r", "c", "n", "p"];
    var pool0 = "", pool1 = "";
    if (hid0 > 0) {
      for (var i = 0; i < orderK.length; i++) {
        var kA = orderK[i], rem0 = maxP[kA] - seen0[kA];
        if (rem0 > 0) pool0 += upCh[kA] + rem0;
      }
      if (!pool0) return null;
    }
    if (hid1 > 0) {
      for (var j = 0; j < orderK.length; j++) {
        var kB = orderK[j], rem1 = maxP[kB] - seen1[kB];
        if (rem1 > 0) pool1 += loCh[kB] + rem1;
      }
      if (!pool1) return null;
    }
    return rows.join("/") + " w " + ((pool0 + pool1) || "-") + " 0 1";
  }

  function uciToBoardMove(uci) {
    if (!uci || !UCI_RE.test(uci)) return null;
    var fc = uci.charCodeAt(0) - 97, fr = 9 - (uci.charCodeAt(1) - 48);
    var tc = uci.charCodeAt(2) - 97, tr = 9 - (uci.charCodeAt(3) - 48);
    if (fr < 0 || fr > 9 || tr < 0 || tr > 9 || fc < 0 || fc > 8 || tc < 0 || tc > 8) return null;
    return { uci: uci, from: [fr, fc], to: [tr, tc], mv: ((fr * 9 + fc) << 7) | (tr * 9 + tc) };
  }

  function boardMoveToUci(fromIdx, toIdx) {
    var fr = (fromIdx / 9) | 0, fc = fromIdx % 9;
    var tr = (toIdx / 9) | 0, tc = toIdx % 9;
    return String.fromCharCode(97 + fc) + (9 - fr) + String.fromCharCode(97 + tc) + (9 - tr);
  }

  function applyUciPair(board, myUci, oppUci) {
    var m1 = uciToBoardMove(myUci), m2 = uciToBoardMove(oppUci);
    if (!m1 || !m2 || !board || board.length !== 90) return null;
    var nb = board.slice();
    var f1 = m1.from[0] * 9 + m1.from[1], t1 = m1.to[0] * 9 + m1.to[1];
    if (nb[f1] < 9 || nb[f1] > 15) return null;
    nb[t1] = nb[f1]; nb[f1] = 0;
    var f2 = m2.from[0] * 9 + m2.from[1], t2 = m2.to[0] * 9 + m2.to[1];
    if (nb[f2] < 1 || nb[f2] > 7) return null;
    nb[t2] = nb[f2]; nb[f2] = 0;
    return nb;
  }

  function diffQuietMove(prevB, curB) {
    if (!prevB || !curB || prevB.length !== 90 || curB.length !== 90) return null;
    var fromIdx = -1, toIdx = -1, movedVal = 0, diffs = 0;
    for (var i = 0; i < 90; i++) {
      var a = prevB[i] | 0, b = curB[i] | 0;
      if (a === b) continue;
      diffs++;
      if (diffs > 2) return null;
      if (a !== 0 && b === 0) { fromIdx = i; movedVal = a; }
      else if (a === 0 && b !== 0) { toIdx = i; }
      else return null;
    }
    if (diffs !== 2 || fromIdx < 0 || toIdx < 0 || (curB[toIdx] | 0) !== movedVal) return null;
    return { from: fromIdx, to: toIdx, uci: boardMoveToUci(fromIdx, toIdx), side: movedVal >= 9 ? 0 : 1 };
  }

  function isStandardXiangqiFenLegal(board) {
    if (!board || board.length !== 90) return false;
    var cnt0 = [0, 0, 0, 0, 0, 0, 0, 0], cnt1 = [0, 0, 0, 0, 0, 0, 0, 0];
    var k0 = -1, k1 = -1;
    for (var i = 0; i < 90; i++) {
      var v = board[i] | 0;
      if (v === 0) continue;
      if (v < 1 || v === 8 || v > 15) return false;
      var s = v >= 9 ? 0 : 1, k = v >= 9 ? v - 8 : v;
      var r = (i / 9) | 0, c = i % 9;
      if (s === 0) cnt0[k]++; else cnt1[k]++;
      if (k === 1) {
        if (c < 3 || c > 5) return false;
        if (s === 0) { if (r < 7 || r > 9) return false; k0 = i; }
        else { if (r < 0 || r > 2) return false; k1 = i; }
      } else if (k === 2) {
        if (s === 0) {
          if (!((r === 9 && (c === 3 || c === 5)) || (r === 8 && c === 4) || (r === 7 && (c === 3 || c === 5)))) return false;
        } else {
          if (!((r === 0 && (c === 3 || c === 5)) || (r === 1 && c === 4) || (r === 2 && (c === 3 || c === 5)))) return false;
        }
      } else if (k === 3) {
        if (s === 0) {
          if (!((r === 9 && (c === 2 || c === 6)) || (r === 7 && (c === 0 || c === 4 || c === 8)) || (r === 5 && (c === 2 || c === 6)))) return false;
        } else {
          if (!((r === 0 && (c === 2 || c === 6)) || (r === 2 && (c === 0 || c === 4 || c === 8)) || (r === 4 && (c === 2 || c === 6)))) return false;
        }
      } else if (k === 7) {
        if (s === 0) {
          if (r >= 7) return false;
          if ((r === 5 || r === 6) && (c & 1)) return false;
        } else {
          if (r <= 2) return false;
          if ((r === 3 || r === 4) && (c & 1)) return false;
        }
      }
    }
    if (cnt0[1] !== 1 || cnt1[1] !== 1 || k0 < 0 || k1 < 0) return false;
    var maxC = [0, 1, 2, 2, 2, 2, 2, 5];
    for (var t = 2; t <= 7; t++) {
      if (cnt0[t] > maxC[t] || cnt1[t] > maxC[t]) return false;
    }
    var kr = (k1 / 9) | 0, kc = k1 % 9;
    for (var d = 0; d < 4; d++) {
      var dr = ORTHO_D[d][0], dc = ORTHO_D[d][1], rr = kr + dr, cc = kc + dc, blk = 0;
      while (rr >= 0 && rr <= 9 && cc >= 0 && cc <= 8) {
        var p = board[rr * 9 + cc] | 0;
        if (p !== 0) {
          if (blk === 0) { if (p === 9 || p === 12) return false; blk = 1; }
          else { if (p === 13) return false; break; }
        }
        rr += dr; cc += dc;
      }
    }
    for (var ni = 0; ni < 8; ni++) {
      var nd = KNIGHT_D[ni], nr = kr + nd[0], nc = kc + nd[1];
      if (nr >= 0 && nr <= 9 && nc >= 0 && nc <= 8 && board[nr * 9 + nc] === 14) {
        var lr = nr + (kr > nr ? (kr - nr === 2 ? 1 : 0) : (nr - kr === 2 ? -1 : 0));
        var lc = nc + (kc > nc ? (kc - nc === 2 ? 1 : 0) : (nc - kc === 2 ? -1 : 0));
        if (board[lr * 9 + lc] === 0) return false;
      }
    }
    if (kr + 1 <= 9 && board[(kr + 1) * 9 + kc] === 15) return false;
    if (kc > 0 && board[kr * 9 + kc - 1] === 15) return false;
    if (kc < 8 && board[kr * 9 + kc + 1] === 15) return false;
    return true;
  }

  /* Choose optimal native engine for current board (Auto-Handoff open Co Up endgame -> Pikafish 50.3MB!) */
  function resolveNativeEngineForBoard(isCoUp, hiddenCnt, board, jieqiPref) {
    if (!isCoUp) return "pikafish";
    if (hiddenCnt === 0 && isStandardXiangqiFenLegal(board)) return "pikafish";
    return jieqiPref === "abjchess" ? "abjchess" : "maskfish";
  }

  /* Vietnamese CaroRules.ts exact win check */
  function caroIsWinAtLocal(cells, cell, stone) {
    var r = (cell / 15) | 0, c = cell % 15, opp = stone === 1 ? 2 : 1;
    for (var d = 0; d < 4; d++) {
      var dr = CARO_DIRS[d][0], dc = CARO_DIRS[d][1];
      var p = 0, nr = r + dr, nc = c + dc;
      while (nr >= 0 && nr < 15 && nc >= 0 && nc < 15 && cells[nr * 15 + nc] === stone) { p++; nr += dr; nc += dc; }
      var a = 0, pr = r - dr, pc = c - dc;
      while (pr >= 0 && pr < 15 && pc >= 0 && pc < 15 && cells[pr * 15 + pc] === stone) { a++; pr -= dr; pc -= dc; }
      var len = p + a + 1;
      if (len >= 5) {
        if (len === 5) {
          var b1 = (nr >= 0 && nr < 15 && nc >= 0 && nc < 15 && cells[nr * 15 + nc] === opp);
          var b2 = (pr >= 0 && pr < 15 && pc >= 0 && pc < 15 && cells[pr * 15 + pc] === opp);
          if (b1 && b2) continue;
        }
        return true;
      }
    }
    return false;
  }

  function findCaroInstantTactic(cells, myStone) {
    var opp = myStone === 1 ? 2 : 1, mustBlock = -1;
    for (var i = 0; i < 225; i++) {
      if (cells[i] !== 0) continue;
      if (caroIsWinAtLocal(cells, i, myStone)) return { cell: i, score: 50000, reason: "Thắng ngay!" };
      if (mustBlock === -1 && caroIsWinAtLocal(cells, i, opp)) mustBlock = i;
    }
    if (mustBlock !== -1) return { cell: mustBlock, score: 40000, reason: "Chặn 4!" };
    return null;
  }

  function buildRapfiBoardCmd(cells, myStone) {
    var lines = ["BOARD"];
    for (var i = 0; i < 225; i++) {
      var v = cells[i] | 0;
      if (v === 0) continue;
      var r = (i / 15) | 0, c = i % 15;
      lines.push(c + "," + r + "," + (v === myStone ? 1 : 2));
    }
    lines.push("DONE");
    return lines.join("\n");
  }

  function parseChessDBText(txt, board) {
    if (!txt || txt.indexOf("move:") === -1) return [];
    var parts = txt.split("|"), out = [];
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i], m = null, sc = 0, rk = 0;
      var kvs = seg.split(",");
      for (var j = 0; j < kvs.length; j++) {
        var kv = kvs[j], colon = kv.indexOf(":");
        if (colon === -1) continue;
        var k = kv.slice(0, colon).trim(), val = kv.slice(colon + 1).trim();
        if (k === "move") m = val;
        else if (k === "score") sc = parseInt(val, 10) || 0;
        else if (k === "rank") rk = parseInt(val, 10) || 0;
      }
      if (!m || !UCI_RE.test(m) || rk < 1) continue;
      var bm = uciToBoardMove(m);
      if (!bm) continue;
      if (board) {
        var fv = board[bm.from[0] * 9 + bm.from[1]] | 0;
        var tv = board[bm.to[0] * 9 + bm.to[1]] | 0;
        if (fv < 9 || fv > 15 || (tv >= 9 && tv <= 15)) continue;
      }
      out.push({ mv: bm.mv, uci: m, from: bm.from, to: bm.to, score: sc, rank: rk });
    }
    out.sort(function (a, b) { return (b.rank - a.rank) || (b.score - a.score); });
    return out;
  }

  function computeAdaptiveBudget(baseMs, room, myK, isPuzzle) {
    var budget = baseMs, effRem = 999;
    if (room && !isPuzzle) {
      var myP = room.players ? room.players[myK] : null;
      var gameTotalSec = room.gameDuration > 0 ? (room.gameDuration <= 60 ? room.gameDuration * 60 : room.gameDuration) : 0;
      var matchElSec = myP && myP.matchElapsedTime > 0 ? Math.round(myP.matchElapsedTime / 1000) : 0;
      var totalRem = gameTotalSec > 0 ? Math.max(0, gameTotalSec - matchElSec) : 999;
      var turnElRaw = room.currTurnElapsedTime || 0;
      var turnElSec = turnElRaw > 120 ? Math.round(turnElRaw / 1000) : turnElRaw;
      var turnRem = room.turnDurationSecs > 0 ? Math.max(0, room.turnDurationSecs - turnElSec) : 999;
      effRem = Math.min(totalRem, turnRem);
      if (effRem <= 8) return { ms: Math.min(budget, 400), effRem: effRem };
      if (effRem <= 18) return { ms: Math.min(budget, 900), effRem: effRem };
    }
    return { ms: budget, effRem: effRem };
  }

  if (typeof window === "undefined") {
    if (typeof module !== "undefined" && module.exports) {
      module.exports = {
        eloConfig: eloConfig,
        pickMoveByElo: pickMoveByElo,
        boardToFen: boardToFen,
        boardToJieqiFen: boardToJieqiFen,
        uciToBoardMove: uciToBoardMove,
        boardMoveToUci: boardMoveToUci,
        applyUciPair: applyUciPair,
        diffQuietMove: diffQuietMove,
        isStandardXiangqiFenLegal: isStandardXiangqiFenLegal,
        resolveNativeEngineForBoard: resolveNativeEngineForBoard,
        caroIsWinAtLocal: caroIsWinAtLocal,
        findCaroInstantTactic: findCaroInstantTactic,
        buildRapfiBoardCmd: buildRapfiBoardCmd,
        parseChessDBText: parseChessDBText,
        computeAdaptiveBudget: computeAdaptiveBudget
      };
    }
    return;
  }

  /* ================= ULTRA MAX DEFAULT CONFIG (iPhone 14 Pro A16 6-Core) ================= */
  var CFG_KEY = "__ct_caxenlo_ios_ultra_v8__";
  var cfg = {
    elo: 3500,
    thinkMs: 1500,
    threads: 6,          /* Full 6-core Lazy SMP on Apple A16 Bionic */
    hashMb: 512,         /* 512 MB default (slider 64 -> 1024 MB!) */
    ponder: true,        /* True continuous 6-core native C++ pondering (< 1ms stop) */
    jieqiEngine: "maskfish", /* "maskfish" (HNN Pro) | "abjchess" (NNUE) */
    autoPlay: false,
    showArrow: true,
    humanMode: false,    /* Ziga instant-tap default (75ms) */
    remoteUci: "",
    posX: null,
    posY: 16
  };
  try {
    var saved = JSON.parse(localStorage.getItem(CFG_KEY) || "null");
    if (saved) {
      for (var sk in saved) {
        if (Object.prototype.hasOwnProperty.call(cfg, sk) && saved[sk] !== null && saved[sk] !== undefined) cfg[sk] = saved[sk];
      }
    }
  } catch (e) {}
  function saveCfg() { try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (e) {} }

  var ui = null;
  var state = {
    cc: null,
    facade: null,
    mode: "idle",
    activeEngine: "none",
    nativeReady: false,
    pendingSearch: null,
    flipped: false,
    myLogicSide: -1,
    lastSig: "",
    bestMove: null,
    panelVisible: true,
    jobId: 0,
    search: null,
    rapfiJob: null,
    moveTimers: [],
    executedSig: "",
    engStatus: "Chờ vào bàn...",
    pfCdbAbort: null,
    pfHist: { roomId: -1, lastTurnId: -1, anchorFen: "", anchorSide: "w", moves: [], lastBoard: null },
    ponder: null,         /* { engine, roomId, fen, posCmd, active, bestUci, bestScore, bestDepth } */
    queuedFens: {},
    lastQueueTs: 0,
    turboNext: false
  };

  /* ================= NATIVE SWIFT <-> JS BRIDGE (< 1ms) ================= */
  function nativeCall(obj) {
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.caxenloNative) {
        window.webkit.messageHandlers.caxenloNative.postMessage(obj);
      }
    } catch (e) {}
  }

  if (cfg.remoteUci) nativeCall({ action: "setRemote", url: cfg.remoteUci });

  function engineTitle(kind) {
    if (kind === "pikafish") return "Pikafish 50MB";
    if (kind === "maskfish") return "Maskfish HNN";
    if (kind === "abjchess") return "AB-JChess NNUE";
    if (kind === "rapfi") return "Rapfi Full";
    return "Chờ bàn...";
  }

  function updateEnginePill(text, styleType) {
    state.engStatus = text;
    var el = document.getElementById("__ct_eng");
    if (!el) return;
    el.textContent = text;
    if (styleType === "pf") { el.style.background = "#dcfce7"; el.style.color = "#15803d"; }
    else if (styleType === "jieqi") { el.style.background = "#fef3c7"; el.style.color = "#92400e"; }
    else if (styleType === "rapfi") { el.style.background = "#fce7f3"; el.style.color = "#9d174d"; }
    else if (styleType === "cdb") { el.style.background = "#e0e7ff"; el.style.color = "#3730a3"; }
    else if (styleType === "ponder") { el.style.background = "#f3e8ff"; el.style.color = "#7e22ce"; }
    else if (styleType === "load") { el.style.background = "#fff7ed"; el.style.color = "#c2410c"; }
    else { el.style.background = "#e0f2fe"; el.style.color = "#0369a1"; }
  }

  function switchNativeEngine(kind, forceApply) {
    if (state.activeEngine === kind && !forceApply) return;
    cancelActiveSearch();
    state.ponder = null;
    if (state.activeEngine !== kind) {
      state.activeEngine = kind;
      state.nativeReady = false;
      updateEnginePill("Nạp " + engineTitle(kind) + "...", "load");
    }
    nativeCall({ action: "switchEngine", kind: kind, threads: cfg.threads, hashMb: cfg.hashMb });
  }

  function stopPonderNative() {
    if (state.ponder && state.ponder.active) {
      state.ponder.active = false;
      if (state.activeEngine === "rapfi") nativeCall({ action: "send", cmd: "YXSTOP" });
      else if (state.activeEngine !== "none") nativeCall({ action: "send", cmd: "stop" });
    }
  }

  function cancelActiveSearch() {
    state.jobId++;
    state.pendingSearch = null;
    stopPonderNative();
    if (state.pfCdbAbort) { try { state.pfCdbAbort.abort(); } catch (e) {} state.pfCdbAbort = null; }
    if (state.search) {
      clearTimeout(state.search.timer);
      state.search.finished = true;
      state.search = null;
      nativeCall({ action: "send", cmd: "stop" });
    }
    if (state.rapfiJob) {
      state.rapfiJob = null;
      nativeCall({ action: "send", cmd: "YXSTOP" });
    }
  }

  function uciScoreFromMatch(sm) {
    var v = parseInt(sm[2], 10) || 0;
    if (sm[1] === "mate") return v > 0 ? (50000 - v) : (-50000 - v);
    return v;
  }

  function publishSearch(task, isFinal) {
    if (!task || task.jobId !== state.jobId) return null;
    var cands = [];
    if (isFinal && cfg.elo < 3500) {
      var src = task.mpvLines, srcDep = task.mpvDepth;
      if (Object.keys(src).length < 2 && task.lastFullMpvLines && task.lastFullMpvDepth >= srcDep - 1) {
        src = task.lastFullMpvLines; srcDep = task.lastFullMpvDepth;
      }
      for (var mk in src) {
        var en = src[mk];
        if (en && UCI_RE.test(en.uci)) cands.push(en);
      }
    }
    if (task.finalBestUci && UCI_RE.test(task.finalBestUci)) {
      var found = false;
      for (var ci = 0; ci < cands.length; ci++) { if (cands[ci].uci === task.finalBestUci) { found = true; break; } }
      if (!found) cands.unshift({ uci: task.finalBestUci, score: task.bestScore, depth: task.bestDepth });
    } else if (task.bestMove && UCI_RE.test(task.bestMove)) {
      cands.unshift({ uci: task.bestMove, score: task.bestScore, depth: task.bestDepth });
    }
    var list = [];
    for (var i = 0; i < cands.length; i++) {
      var bm = uciToBoardMove(cands[i].uci);
      if (!bm) continue;
      if (task.board) {
        var fv = task.board[bm.from[0] * 9 + bm.from[1]] | 0;
        if (fv < 9 || fv > 15) continue;
      }
      list.push({ mv: bm.mv, uci: cands[i].uci, from: bm.from, to: bm.to, score: cands[i].score, depth: cands[i].depth || task.bestDepth });
    }
    if (!list.length) return null;
    list.sort(function (a, b) { return (b.score - a.score) || (b.depth - a.depth); });
    var picked = isFinal ? pickMoveByElo(list, cfg.elo, false) : list[0];
    var mvObj = {
      type: "xq", mode: task.mode, from: picked.from, to: picked.to, uci: picked.uci, ponder: task.bestPonder || "",
      flipped: task.flipped, score: picked.score, depth: picked.depth || task.bestDepth, sig: task.sig
    };
    state.bestMove = mvObj;
    var bf = picked.from[0] * 9 + picked.from[1];
    var pName = PIECE_NAME[kindOf(task.board[bf])] || "Quân";
    var isUp = task.isCoUp && task.mys && task.mys[bf] === 1;
    var npsStr = task.bestNps >= 1000000 ? ((task.bestNps / 1000000).toFixed(2) + "M/s") : (Math.round(task.bestNps / 1000) + "k/s");
    var sdStr = task.bestSelDepth > 0 ? ("/" + task.bestSelDepth) : "";
    setInfo(
      engineTitle(task.engine) + (task.turbo ? " 🔥" : "") + ": <b>" + pName + (isUp ? " (Úp)" : "") + " [" + mvObj.from + "]→[" + mvObj.to + "]</b><br>" +
      "Điểm: <b>" + formatScoreShort(mvObj) + "</b> | d" + mvObj.depth + sdStr + " | " + cfg.threads + "T | " + npsStr
    );
    if (cfg.showArrow) drawOverlay(mvObj, formatScoreShort(mvObj));
    return mvObj;
  }

  function finishNativeSearch(task) {
    if (!task || state.search !== task || task.finished) return;
    task.finished = true;
    clearTimeout(task.timer);
    state.search = null;
    var mvObj = publishSearch(task, true);
    if (mvObj && cfg.ponder && cfg.elo >= 2800 && !task.isPuzzle && task.roomId > 0 && mvObj.ponder && UCI_RE.test(mvObj.ponder)) {
      armNativePonder(task, mvObj.uci, mvObj.ponder);
    }
    if (mvObj && cfg.autoPlay && state.lastSig === task.sig && state.executedSig !== task.sig) {
      scheduleAutoMove(mvObj, task.sig);
    }
  }

  function armNativePonder(task, myUci, oppUci) {
    if (task.isCoUp) return; /* Only ponder deterministic open positions (or full standard Xiangqi) */
    var pb = applyUciPair(task.board, myUci, oppUci);
    if (!pb || !isStandardXiangqiFenLegal(pb)) return;
    var pFen = boardToFen(pb, "w");
    state.ponder = {
      engine: task.engine, roomId: task.roomId, fen: pFen, posCmd: "position fen " + pFen,
      active: false, bestUci: "", bestScore: -999999, bestDepth: 0
    };
    queueChessDB(pFen);
  }

  function startNativePonderIfArmed() {
    var p = state.ponder;
    if (!cfg.ponder || !p || p.active || !state.nativeReady || state.search || state.activeEngine !== p.engine) return;
    p.active = true;
    updateEnginePill("Ponder 6T...", "ponder");
    nativeCall({ action: "send", cmd: p.posCmd });
    nativeCall({ action: "send", cmd: "go ponder" });
  }

  window.__caxenloOnEngineStatus = function (kind, msg) {
    if (kind === state.activeEngine || kind === "none") {
      updateEnginePill(msg, kind === "rapfi" ? "rapfi" : (kind === "pikafish" ? "pf" : "jieqi"));
    }
  };

  window.__caxenloOnEngineLine = function (kind, line) {
    if (!line || kind !== state.activeEngine) return;

    /* 1. RAPFI GOMOCUP OUTPUT */
    if (kind === "rapfi") {
      var trimmed = line.trim();
      if (trimmed === "OK" || trimmed.indexOf("MESSAGE Rapfi ARM64 Ready") === 0) {
        if (!state.nativeReady) {
          state.nativeReady = true;
          updateEnginePill("Rapfi " + cfg.threads + "T", "rapfi");
          if (state.pendingSearch) { var fnR = state.pendingSearch; state.pendingSearch = null; fnR(); }
        }
        return;
      }
      var rj = state.rapfiJob;
      if (!rj || rj.jobId !== state.jobId) return;
      var dm = RAPFI_MSG_RE.exec(trimmed);
      if (dm) {
        rj.depth = parseInt(dm[1], 10) || rj.depth;
        rj.evalText = dm[2];
        setInfo("Rapfi ARM64 (" + cfg.threads + "T): <b>d" + rj.depth + "</b> | Điểm: <b>" + rj.evalText + "</b>");
        return;
      }
      var mm = RAPFI_MV_RE.exec(trimmed);
      if (mm) {
        state.rapfiJob = null;
        var rx = parseInt(mm[1], 10), ry = parseInt(mm[2], 10), cell = ry * 15 + rx;
        if (rx < 0 || rx >= 15 || ry < 0 || ry >= 15 || rj.cells[cell] !== 0) return;
        var mvObj = { type: "caro", cell: cell, row: ry, col: rx, score: 100, depth: rj.depth || 0, evalText: rj.evalText || "Rapfi", sig: rj.sig };
        state.bestMove = mvObj;
        updateEnginePill("Rapfi " + cfg.threads + "T", "rapfi");
        setInfo("Rapfi ARM64: <b>Ô (" + (ry + 1) + "," + (rx + 1) + ")</b><br>Đánh giá: <b>" + (rj.evalText || "Tối ưu") + "</b> | d" + (rj.depth || "?") + " | " + cfg.threads + "T");
        if (cfg.showArrow) drawOverlay(mvObj, rj.evalText || "Rapfi");
        if (cfg.autoPlay && state.lastSig === rj.sig && state.executedSig !== rj.sig) scheduleAutoMove(mvObj, rj.sig);
      }
      return;
    }

    /* 2. UCI ENGINES: PIKAFISH / MASKFISH / AB-JCHESS */
    if (line === "readyok") {
      if (!state.nativeReady) {
        state.nativeReady = true;
        updateEnginePill(engineTitle(kind) + " " + cfg.threads + "T", kind === "pikafish" ? "pf" : "jieqi");
        if (state.pendingSearch) { var fnU = state.pendingSearch; state.pendingSearch = null; fnU(); }
      }
      return;
    }

    /* Handle live Ponder updates while opponent thinks */
    if (state.ponder && state.ponder.active && !state.search) {
      if (line.indexOf("info ") === 0) {
        var smP = MOVE_SCORE_RE.exec(line), dmP = MOVE_DEPTH_RE.exec(line), pvP = MOVE_PV_RE.exec(line);
        if (smP && dmP && pvP && line.indexOf("bound") === -1) {
          state.ponder.bestDepth = parseInt(dmP[1], 10) || state.ponder.bestDepth;
          state.ponder.bestScore = uciScoreFromMatch(smP);
          state.ponder.bestUci = pvP[1];
          var scP = state.ponder.bestScore > 40000 ? "Sát!" : ((state.ponder.bestScore >= 0 ? "+" : "") + (state.ponder.bestScore / 100).toFixed(2));
          updateEnginePill("Ponder d" + state.ponder.bestDepth, "ponder");
          setInfo("Lượt đối thủ · <b>Ponder " + cfg.threads + "T d" + state.ponder.bestDepth + "</b> (" + scP + ")");
        }
      }
      return;
    }

    var task = state.search;
    if (!task || task.finished || task.jobId !== state.jobId) return;

    if (line.indexOf("bestmove ") === 0) {
      var toks = line.split(/\s+/);
      var mvStr = toks[1] || "";
      if (UCI_RE.test(mvStr)) task.finalBestUci = mvStr;
      if (toks[2] === "ponder" && toks[3] && UCI_RE.test(toks[3])) task.bestPonder = toks[3];
      finishNativeSearch(task);
      return;
    }

    if (line.indexOf("info ") === 0) {
      var sm = MOVE_SCORE_RE.exec(line);
      if (!sm) return;
      var isBound = line.indexOf("upperbound") !== -1 || line.indexOf("lowerbound") !== -1;
      var sc = uciScoreFromMatch(sm);
      var dm = MOVE_DEPTH_RE.exec(line), sdm = MOVE_SELDEPTH_RE.exec(line);
      var nm = MOVE_NODES_RE.exec(line), npm = MOVE_NPS_RE.exec(line);
      var pv = MOVE_PV_RE.exec(line), mp = MOVE_MPV_RE.exec(line);
      var mpIdx = mp ? parseInt(mp[1], 10) : 1;
      var dep = dm ? parseInt(dm[1], 10) : task.bestDepth;
      if (sdm) task.bestSelDepth = parseInt(sdm[1], 10) || task.bestSelDepth;
      if (nm) task.bestNodes = parseInt(nm[1], 10) || task.bestNodes;
      if (npm) task.bestNps = parseInt(npm[1], 10) || task.bestNps;
      var mvUci = pv ? pv[1] : "";
      if (isBound) {
        if (!task.bestMove && mpIdx === 1 && mvUci) { task.bestMove = mvUci; task.bestScore = sc; task.bestDepth = dep; }
        return;
      }
      if (mpIdx === 1) {
        task.bestScore = sc; task.bestDepth = dep;
        if (mvUci) task.bestMove = mvUci;
      }
      if (mvUci) {
        if (dep > task.mpvDepth) {
          if (Object.keys(task.mpvLines).length >= 2) {
            task.lastFullMpvDepth = task.mpvDepth; task.lastFullMpvLines = task.mpvLines;
          }
          task.mpvDepth = dep; task.mpvLines = {};
        }
        if (dep === task.mpvDepth) task.mpvLines[mpIdx] = { uci: mvUci, score: sc, depth: dep };
      }
      if (mpIdx === 1) {
        var now = Date.now();
        if (now - task.lastUiTs >= 120) { task.lastUiTs = now; publishSearch(task, false); }
      }
    }
  };

  /* ================= COCOS 3.8.7 & ZINGPLAY PUREMVC (READ-ONLY — ZERO System.import!) ================= */
  /* CRITICAL: Never call System.import("cc") or System.import("chunks:///_virtual/AppFacade.ts") before Cocos boots,
     otherwise SystemJS caches a rejected promise before import-map.json & main bundle load and freezes #splash! */
  function ensureCC() {
    if (state.cc && state.facade) return;
    if (!state.cc && typeof window.cc !== "undefined" && window.cc && window.cc.director && window.cc.Component) {
      state.cc = window.cc;
    }
    if (typeof System === "undefined") return;
    try {
      if (!state.facade && typeof System.get === "function") {
        var m = System.get("chunks:///_virtual/AppFacade.ts");
        if (m && m.default && typeof m.default.getInstance === "function") state.facade = m.default.getInstance();
      }
      if ((!state.cc || !state.facade) && typeof System.entries === "function") {
        var it = System.entries(), st;
        while (!(st = it.next()).done) {
          var pair = st.value;
          if (!pair || !pair[0] || !pair[1]) continue;
          var id = String(pair[0]), mod = pair[1];
          if (!state.cc && mod.director && mod.Component && (id === "cc" || id.indexOf("/cc.") !== -1 || id.slice(-6) === "/cc.js")) {
            state.cc = mod;
          }
          if (!state.facade && id.indexOf("AppFacade") !== -1 && mod.default && typeof mod.default.getInstance === "function") {
            state.facade = mod.default.getInstance();
          }
        }
      }
    } catch (e) {}
  }

  function getFacade() {
    if (!state.facade) ensureCC();
    return state.facade;
  }

  function getUiSize(cc, scene) {
    if (scene && cc.Canvas && cc.UITransform) {
      var cComp = scene.getComponentInChildren(cc.Canvas);
      if (cComp && cComp.node) {
        var tr = cComp.node.getComponent(cc.UITransform);
        if (tr && tr.width > 0 && tr.height > 0) return { width: tr.width, height: tr.height };
      }
    }
    return cc.view ? cc.view.getVisibleSize() : { width: 720, height: 1280 };
  }

  function uiToClient(uiPos, cc, scene) {
    var canvas = document.getElementById("GameCanvas");
    if (!canvas) return null;
    var rect = canvas.getBoundingClientRect();
    var vs = getUiSize(cc, scene);
    if (!vs || !vs.width || !vs.height || !rect.width || !rect.height) return null;
    return { clientX: rect.left + (uiPos.x / vs.width) * rect.width, clientY: rect.top + (1 - uiPos.y / vs.height) * rect.height, scaleX: rect.width / vs.width };
  }

  function getActiveSceneInfo() {
    var cc = state.cc;
    if (!cc || !cc.director || !cc.Component) return null;
    var scene = cc.director.getScene();
    if (!scene) return null;
    var comps = scene.getComponentsInChildren(cc.Component);
    var chessboard = null, caroView = null;
    for (var i = 0; i < comps.length; i++) {
      var c = comps[i];
      if (!chessboard && typeof c._getCellPosition === "function" && c.piecesContainer) chessboard = c;
      if (!caroView && c._mapStones instanceof Map && typeof c.cellPosition === "function" && c.boardNode) caroView = c;
    }
    return { cc: cc, scene: scene, name: scene.name || "", chessboard: chessboard, caroView: caroView };
  }

  function extractBoardFromCells(cells, myLogicSide, isCoUp) {
    if (!cells || cells.length !== 90) return null;
    var flipped = false;
    for (var k = 0; k < 90; k++) {
      var ck = cells[k];
      if (ck && ck.piece && ck.piece.type === 6 && ck.piece.side === myLogicSide) {
        if (((k / 9) | 0) >= 7) flipped = true;
        break;
      }
    }
    var board = new Array(90), mys = isCoUp ? new Array(90) : null, cnt = 0, hiddenCnt = 0;
    for (var i = 0; i < 90; i++) { board[i] = 0; if (mys) mys[i] = 0; }
    for (var vIdx = 0; vIdx < 90; vIdx++) {
      var cell = cells[vIdx];
      if (!cell || !cell.piece || cell.piece.type < 0 || cell.piece.type > 6) continue;
      var vr = (vIdx / 9) | 0, vc = vIdx % 9;
      var er = flipped ? vr : (9 - vr), ec = flipped ? (8 - vc) : vc;
      var eIdx = er * 9 + ec, kind = CLIENT_TO_KIND[cell.piece.type];
      board[eIdx] = (cell.piece.side === myLogicSide) ? (kind + 8) : kind;
      if (mys) { var h = cell.piece.isOpen ? 0 : 1; mys[eIdx] = h; if (h) hiddenCnt++; }
      cnt++;
    }
    return cnt >= 2 ? { board: board, mys: mys, flipped: flipped, hiddenCnt: hiddenCnt, pieceCnt: cnt } : null;
  }

  function vIdxToEIdx(vIdx, flipped) {
    var vr = (vIdx / 9) | 0, vc = vIdx % 9;
    return (flipped ? vr : (9 - vr)) * 9 + (flipped ? (8 - vc) : vc);
  }

  function engineToVIdx(rc, flipped) {
    var vr = flipped ? rc[0] : (9 - rc[0]), vc = flipped ? (8 - rc[1]) : rc[1];
    return { vr: vr, vc: vc, vIdx: vr * 9 + vc };
  }

  function extractAllowedMovesFromLogic(logic, myLogicSide, flipped) {
    if (!logic || !logic.board || !logic.board.cells || typeof logic.generateAllValidMoves !== "function") return null;
    var uciList = [], cells = logic.board.cells;
    try {
      for (var i = 0; i < 90; i++) {
        var cell = cells[i];
        if (!cell || !cell.piece || cell.piece.side !== myLogicSide || cell.piece.type < 0 || cell.piece.type > 6) continue;
        var mvs = logic.generateAllValidMoves(cell);
        if (!mvs || !mvs.length) continue;
        var ef = vIdxToEIdx(i, flipped);
        for (var j = 0; j < mvs.length; j++) {
          var m = mvs[j];
          if (m && m.to && typeof m.to.index === "number") {
            var et = vIdxToEIdx(m.to.index, flipped);
            uciList.push(boardMoveToUci(ef, et));
          }
        }
      }
    } catch (e) { return null; }
    return uciList.length ? uciList : null;
  }

  function updatePfHistory(roomId, turnId, curBoard, isMyTurn) {
    var h = state.pfHist;
    if (h.roomId !== roomId || !h.lastBoard) {
      h.roomId = roomId; h.lastTurnId = turnId; h.anchorSide = isMyTurn ? "w" : "b";
      h.anchorFen = boardToFen(curBoard, h.anchorSide); h.moves = []; h.lastBoard = curBoard.slice();
      return;
    }
    var same = true;
    for (var i = 0; i < 90; i++) { if (h.lastBoard[i] !== curBoard[i]) { same = false; break; } }
    if (same) return;
    var dm = diffQuietMove(h.lastBoard, curBoard);
    var expectSide = isMyTurn ? 1 : 0;
    var turnStepOk = (turnId === h.lastTurnId + 1) || (turnId === h.lastTurnId);
    if (dm && dm.side === expectSide && turnStepOk && h.moves.length < 40 && isStandardXiangqiFenLegal(curBoard)) {
      h.moves.push(dm.uci); h.lastTurnId = turnId; h.lastBoard = curBoard.slice();
    } else {
      h.lastTurnId = turnId; h.anchorSide = isMyTurn ? "w" : "b";
      h.anchorFen = boardToFen(curBoard, h.anchorSide); h.moves = []; h.lastBoard = curBoard.slice();
    }
  }

  function buildPositionCmd(curFen, useHist) {
    if (!useHist) return "position fen " + curFen;
    var h = state.pfHist;
    if (h.anchorFen && h.moves.length > 0 && (((h.anchorSide === "w" ? 0 : 1) + h.moves.length) & 1) === 0) {
      return "position fen " + h.anchorFen + " moves " + h.moves.join(" ");
    }
    return "position fen " + curFen;
  }

  function queueChessDB(fen) {
    if (!fen || typeof fetch !== "function" || cfg.elo < 2800) return;
    if (state.queuedFens[fen]) return;
    var now = Date.now();
    if (now - state.lastQueueTs < 1500) return;
    state.lastQueueTs = now;
    state.queuedFens[fen] = 1;
    var keys = Object.keys(state.queuedFens);
    if (keys.length > 80) delete state.queuedFens[keys[0]];
    try { fetch("https://www.chessdb.cn/chessdb.php?action=queue&board=" + encodeURIComponent(fen)).catch(function () {}); } catch (e) {}
  }

  function queryChessDB(fen, board, timeoutMs) {
    return new Promise(function (resolve) {
      if (typeof fetch !== "function") { resolve(null); return; }
      var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      state.pfCdbAbort = ctrl;
      var done = false;
      var tm = setTimeout(function () {
        if (!done) { done = true; if (ctrl) { try { ctrl.abort(); } catch (e) {} } resolve(null); }
      }, timeoutMs || 380);
      fetch("https://www.chessdb.cn/chessdb.php?action=queryall&board=" + encodeURIComponent(fen), ctrl ? { signal: ctrl.signal } : undefined)
        .then(function (r) { return r.ok ? r.text() : ""; })
        .then(function (txt) {
          if (done) return;
          done = true; clearTimeout(tm);
          var cands = parseChessDBText(txt, board);
          resolve(cands.length ? cands : null);
        }).catch(function () { if (!done) { done = true; clearTimeout(tm); resolve(null); } });
    });
  }

  function adoptChessDBResult(cands, board, flipped, sig, jobId) {
    if (jobId !== state.jobId || state.lastSig !== sig || !cands || !cands.length) return false;
    if (cfg.elo >= 3500 && cands[0].rank < 2 && cands[0].score <= 20000) return false;
    var picked;
    if (cfg.elo >= 3500) {
      var topSc = cands[0].score, topRk = cands[0].rank, eq = [];
      for (var i = 0; i < cands.length && i < 4; i++) { if (cands[i].rank === topRk && (topSc - cands[i].score) <= 3) eq.push(cands[i]); }
      picked = eq[(Math.random() * eq.length) | 0] || cands[0];
    } else {
      picked = pickMoveByElo(cands, cfg.elo, false);
    }
    if (!picked) return false;
    if (state.search && state.search.jobId === jobId) {
      clearTimeout(state.search.timer); state.search.finished = true; state.search = null;
      nativeCall({ action: "send", cmd: "stop" });
    }
    var mvObj = { type: "xq", mode: "cotuong", from: picked.from, to: picked.to, uci: picked.uci, flipped: flipped, score: picked.score, depth: 0, bookName: "ChessDB", sig: sig };
    state.bestMove = mvObj;
    var pName = PIECE_NAME[kindOf(board[picked.from[0] * 9 + picked.from[1]])] || "Quân";
    updateEnginePill("ChessDB 3700+", "cdb");
    setInfo("<b>" + pName + " [" + mvObj.from + "]→[" + mvObj.to + "]</b><br><b>ChessDB 3700+</b> | Điểm: <b>" + (picked.score > 20000 ? "Sát cục!" : ((picked.score >= 0 ? "+" : "") + (picked.score / 100).toFixed(2))) + "</b>");
    if (cfg.showArrow) drawOverlay(mvObj, formatScoreShort(mvObj));
    if (cfg.autoPlay && state.executedSig !== sig) scheduleAutoMove(mvObj, sig);
    return true;
  }

  /* ================= SEARCH DISPATCHERS (NATIVE ARM64) ================= */
  function startNativeXQSearch(board, mys, flipped, isCoUp, isPuzzle, cap0, cap1, sig, hiddenCnt, allowedList, budgetInfo, roomId) {
    var prevPonder = state.ponder;
    cancelActiveSearch();
    state.ponder = null;
    var jobId = state.jobId;
    var isTurbo = state.turboNext;
    state.turboNext = false;
    var budget = isTurbo ? 10000 : (typeof budgetInfo === "object" && budgetInfo ? budgetInfo.ms : (budgetInfo || cfg.thinkMs));

    var wantEngine = resolveNativeEngineForBoard(isCoUp, hiddenCnt, board, cfg.jieqiEngine);
    switchNativeEngine(wantEngine, false);

    var fen = wantEngine === "pikafish" ? boardToFen(board, "w") : boardToJieqiFen(board, mys, cap0, cap1);
    if (!fen) { setInfo("Lỗi tạo FEN bàn cờ"); return; }
    var posCmd = wantEngine === "pikafish" ? buildPositionCmd(fen, !isPuzzle && !isCoUp) : ("position fen " + fen);

    /* Instant forced-mate adoption from Ponder hit! */
    if (prevPonder && prevPonder.engine === wantEngine && prevPonder.fen === fen && prevPonder.bestUci && prevPonder.bestScore >= 49000) {
      var pm = uciToBoardMove(prevPonder.bestUci);
      if (pm && board[pm.from[0] * 9 + pm.from[1]] >= 9) {
        var pObj = { type: "xq", mode: isPuzzle ? "cothe" : (isCoUp ? "coup" : "cotuong"), from: pm.from, to: pm.to, uci: prevPonder.bestUci, flipped: flipped, score: prevPonder.bestScore, depth: prevPonder.bestDepth, sig: sig };
        state.bestMove = pObj;
        setInfo("Ponder Sát cục! <b>[" + pObj.from + "]→[" + pObj.to + "]</b> | d" + pObj.depth);
        if (cfg.showArrow) drawOverlay(pObj, formatScoreShort(pObj));
        if (cfg.autoPlay && state.executedSig !== sig) scheduleAutoMove(pObj, sig);
        return;
      }
    }

    function launchNow() {
      if (jobId !== state.jobId) return;
      var eloC = eloConfig(cfg.elo, false);
      var wantMpv = cfg.elo < 3500 ? 4 : 1;
      var task = {
        jobId: jobId, engine: wantEngine, mode: isPuzzle ? "cothe" : (isCoUp ? "coup" : "cotuong"),
        board: board.slice(), mys: mys ? mys.slice() : null, flipped: flipped, isCoUp: isCoUp, isPuzzle: isPuzzle,
        roomId: roomId || 0, sig: sig, fen: fen, posCmd: posCmd, budget: budget, turbo: isTurbo,
        bestMove: "", finalBestUci: "", bestPonder: "", bestScore: -999999, bestDepth: 0, bestSelDepth: 0, bestNodes: 0, bestNps: 0,
        mpvDepth: 0, mpvLines: {}, lastFullMpvDepth: 0, lastFullMpvLines: null, lastUiTs: 0, finished: false, timer: null
      };
      state.search = task;
      updateEnginePill(engineTitle(wantEngine) + " " + cfg.threads + "T", wantEngine === "pikafish" ? "pf" : "jieqi");
      nativeCall({ action: "send", cmd: "setoption name MultiPV value " + wantMpv });
      nativeCall({ action: "send", cmd: posCmd });
      var depthPart = eloC.pfDepth > 0 ? ("depth " + eloC.pfDepth + " ") : "";
      var smPart = (isCoUp && allowedList && allowedList.length > 0) ? (" searchmoves " + allowedList.join(" ")) : "";
      nativeCall({ action: "send", cmd: "go " + depthPart + "movetime " + budget + smPart });
      task.timer = setTimeout(function () {
        if (state.search === task && !task.finished) {
          nativeCall({ action: "send", cmd: "stop" });
          setTimeout(function () { finishNativeSearch(task); }, 350);
        }
      }, budget + 1500);
    }

    if (state.nativeReady) launchNow();
    else state.pendingSearch = launchNow;

    /* Parallel 0ms ChessDB 3700+ probe on standard Xiangqi */
    if (wantEngine === "pikafish" && !isPuzzle && !isCoUp && !isTurbo && cfg.elo >= 2800) {
      queryChessDB(fen, board, 380).then(function (cands) {
        if (cands && cands.length && (cands[0].rank >= 2 || cands[0].score > 20000)) {
          adoptChessDBResult(cands, board, flipped, sig, jobId);
        } else if (!cands) {
          queueChessDB(fen);
        }
      });
    }
  }

  function startNativeCaroSearch(cells, stone, sig) {
    cancelActiveSearch();
    var jobId = state.jobId;
    var isTurbo = state.turboNext;
    state.turboNext = false;
    var instant = findCaroInstantTactic(cells, stone);
    if (instant && cfg.elo >= 1800) {
      var r0 = (instant.cell / 15) | 0, c0 = instant.cell % 15;
      var mv0 = { type: "caro", cell: instant.cell, row: r0, col: c0, score: instant.score, depth: 1, evalText: instant.reason, sig: sig };
      state.bestMove = mv0;
      setInfo("Luật Caro VN: <b>Ô (" + (r0 + 1) + "," + (c0 + 1) + ")</b><br><b>" + instant.reason + "</b>");
      if (cfg.showArrow) drawOverlay(mv0, instant.reason);
      if (cfg.autoPlay && state.executedSig !== sig) scheduleAutoMove(mv0, sig);
      return;
    }

    switchNativeEngine("rapfi", false);
    function launchCaro() {
      if (jobId !== state.jobId) return;
      var eloC = eloConfig(cfg.elo, true);
      var budget = isTurbo ? 10000 : (cfg.elo < 2400 ? Math.min(cfg.thinkMs, 600) : cfg.thinkMs);
      state.rapfiJob = { jobId: jobId, cells: cells.slice(), stone: stone, sig: sig, depth: 0, evalText: "" };
      updateEnginePill("Rapfi " + cfg.threads + "T", "rapfi");
      setInfo("Rapfi ARM64 (" + cfg.threads + "T) đang tính (" + (budget / 1000).toFixed(1) + "s)...");
      nativeCall({ action: "send", cmd: "INFO timeout_turn " + budget });
      nativeCall({ action: "send", cmd: "INFO timeout_match 300000" });
      nativeCall({ action: "send", cmd: "INFO time_left 300000" });
      nativeCall({ action: "send", cmd: "INFO max_depth " + eloC.rapfiDepth });
      nativeCall({ action: "send", cmd: buildRapfiBoardCmd(cells, stone) });
    }
    if (state.nativeReady) launchCaro();
    else state.pendingSearch = launchCaro;
  }

  /* ================= SVG OVERLAY & NATIVE 2-STEP EXECUTION ================= */
  function getXQCellCoordsByVIdx(vIdx) {
    var info = getActiveSceneInfo();
    if (!info || !info.chessboard) return null;
    var cc = info.cc, cb = info.chessboard, vr = (vIdx / 9) | 0, vc = vIdx % 9;
    var local = cb._getCellPosition(vr, vc);
    if (!local) return null;
    var uiTr = cb.piecesContainer.getComponent(cc.UITransform);
    if (!uiTr) return null;
    var uiPos = uiTr.convertToWorldSpaceAR(cc.v3(local.x, local.y, 0));
    var scr = uiToClient(uiPos, cc, info.scene);
    if (!scr) return null;
    return { clientX: scr.clientX, clientY: scr.clientY, cellPx: (cb._cellSize ? cb._cellSize.width : 79) * scr.scaleX };
  }

  function getCaroCellCoords(cellIdx) {
    var info = getActiveSceneInfo();
    if (!info || !info.caroView || !info.caroView.boardNode) return null;
    var cc = info.cc, cv = info.caroView, local = cv.cellPosition(cellIdx);
    if (!local) return null;
    var uiTr = cv.boardNode.getComponent(cc.UITransform);
    if (!uiTr) return null;
    var uiPos = uiTr.convertToWorldSpaceAR(cc.v3(local.x, local.y, 0));
    var scr = uiToClient(uiPos, cc, info.scene);
    if (!scr) return null;
    var pNext = cellIdx % 15 < 14 ? cv.cellPosition(cellIdx + 1) : cv.cellPosition(cellIdx - 1);
    var scrNext = uiToClient(uiTr.convertToWorldSpaceAR(cc.v3(pNext.x, pNext.y, 0)), cc, info.scene);
    var cellPx = scrNext ? Math.max(14, Math.abs(scrNext.clientX - scr.clientX)) : 22;
    return { clientX: scr.clientX, clientY: scr.clientY, uiX: uiPos.x, uiY: uiPos.y, cellPx: cellPx, info: info };
  }

  var svgNS = "http://www.w3.org/2000/svg";
  var arrowSvg = document.createElementNS(svgNS, "svg");
  arrowSvg.id = "__ct_arrow_svg";
  arrowSvg.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483640;overflow:visible";
  document.body.appendChild(arrowSvg);

  function clearArrow() { while (arrowSvg.firstChild) arrowSvg.removeChild(arrowSvg.firstChild); }

  function drawPill(mx, my, label) {
    var w = Math.max(46, label.length * 6.8 + 14);
    var rect = document.createElementNS(svgNS, "rect");
    rect.setAttribute("x", mx - w / 2); rect.setAttribute("y", my - 9.5);
    rect.setAttribute("width", w); rect.setAttribute("height", 19); rect.setAttribute("rx", 9.5);
    rect.setAttribute("fill", "#ffffff"); rect.setAttribute("stroke", "#0284c7"); rect.setAttribute("stroke-width", "1.5");
    arrowSvg.appendChild(rect);
    var txt = document.createElementNS(svgNS, "text");
    txt.setAttribute("x", mx); txt.setAttribute("y", my + 3.5);
    txt.setAttribute("text-anchor", "middle"); txt.setAttribute("fill", "#0369a1");
    txt.setAttribute("font-size", "10.5"); txt.setAttribute("font-weight", "800");
    txt.setAttribute("font-family", "-apple-system,system-ui,sans-serif");
    txt.textContent = label;
    arrowSvg.appendChild(txt);
  }

  function drawOverlay(mv, label) {
    clearArrow();
    if (!cfg.showArrow || !mv) return;
    var defs = document.createElementNS(svgNS, "defs");
    defs.innerHTML =
      '<linearGradient id="__ct_grad" x1="0%" y1="0%" x2="100%" y2="0%">' +
        '<stop offset="0%" stop-color="#2563eb" stop-opacity="0.94"/>' +
        '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0.99"/>' +
      '</linearGradient>' +
      '<filter id="__ct_glow" x="-30%" y="-30%" width="160%" height="160%">' +
        '<feDropShadow dx="0" dy="2" stdDeviation="2.5" flood-color="#0284c7" flood-opacity="0.65"/>' +
      '</filter>' +
      '<marker id="__ct_head" viewBox="0 0 12 12" refX="8" refY="6" markerWidth="6.5" markerHeight="6.5" orient="auto">' +
        '<path d="M 1 1.5 L 11 6 L 1 10.5 L 3.4 6 z" fill="#38bdf8" stroke="#ffffff" stroke-width="0.9"/>' +
      '</marker>';
    arrowSvg.appendChild(defs);

    if (mv.type === "caro") {
      var cc1 = getCaroCellCoords(mv.cell);
      if (!cc1) return;
      var cx = cc1.clientX, cy = cc1.clientY, cr = Math.max(9, Math.min(20, cc1.cellPx * 0.48));
      var o1 = document.createElementNS(svgNS, "circle");
      o1.setAttribute("cx", cx); o1.setAttribute("cy", cy); o1.setAttribute("r", cr + 4);
      o1.setAttribute("fill", "rgba(56,189,248,0.22)"); o1.setAttribute("stroke", "#ffffff"); o1.setAttribute("stroke-width", "3.2");
      arrowSvg.appendChild(o1);
      var i1 = document.createElementNS(svgNS, "circle");
      i1.setAttribute("cx", cx); i1.setAttribute("cy", cy); i1.setAttribute("r", cr);
      i1.setAttribute("fill", "rgba(37,99,235,0.28)"); i1.setAttribute("stroke", "#0284c7"); i1.setAttribute("stroke-width", "2.6");
      i1.setAttribute("filter", "url(#__ct_glow)");
      arrowSvg.appendChild(i1);
      if (label) drawPill(cx, cy - cr - 14, label);
      return;
    }

    var vf = engineToVIdx(mv.from, mv.flipped), vt = engineToVIdx(mv.to, mv.flipped);
    var c1 = getXQCellCoordsByVIdx(vf.vIdx), c2 = getXQCellCoordsByVIdx(vt.vIdx);
    if (!c1 || !c2) return;
    var x1 = c1.clientX, y1 = c1.clientY, x2 = c2.clientX, y2 = c2.clientY;
    var dx = x2 - x1, dy = y2 - y1, dist = Math.sqrt(dx * dx + dy * dy) || 1;
    var ux = dx / dist, uy = dy / dist, r = Math.max(12, Math.min(24, c1.cellPx * 0.42));
    var sx = x1 + ux * (r * 0.32), sy = y1 + uy * (r * 0.32);
    var ex = x2 - ux * (r * 0.55), ey = y2 - uy * (r * 0.55);
    var r1 = document.createElementNS(svgNS, "circle");
    r1.setAttribute("cx", x1); r1.setAttribute("cy", y1); r1.setAttribute("r", r);
    r1.setAttribute("fill", "rgba(37,99,235,0.16)"); r1.setAttribute("stroke", "#2563eb"); r1.setAttribute("stroke-width", "2.8");
    arrowSvg.appendChild(r1);
    var r2 = document.createElementNS(svgNS, "circle");
    r2.setAttribute("cx", x2); r2.setAttribute("cy", y2); r2.setAttribute("r", r * 0.85);
    r2.setAttribute("fill", "rgba(56,189,248,0.22)"); r2.setAttribute("stroke", "#38bdf8");
    r2.setAttribute("stroke-width", "2.4"); r2.setAttribute("stroke-dasharray", "5 3");
    arrowSvg.appendChild(r2);
    var bgL = document.createElementNS(svgNS, "line");
    bgL.setAttribute("x1", sx); bgL.setAttribute("y1", sy); bgL.setAttribute("x2", ex); bgL.setAttribute("y2", ey);
    bgL.setAttribute("stroke", "rgba(255,255,255,0.92)"); bgL.setAttribute("stroke-width", "8.5"); bgL.setAttribute("stroke-linecap", "round");
    arrowSvg.appendChild(bgL);
    var fgL = document.createElementNS(svgNS, "line");
    fgL.setAttribute("x1", sx); fgL.setAttribute("y1", sy); fgL.setAttribute("x2", ex); fgL.setAttribute("y2", ey);
    fgL.setAttribute("stroke", "url(#__ct_grad)"); fgL.setAttribute("stroke-width", "5.5");
    fgL.setAttribute("stroke-linecap", "round"); fgL.setAttribute("marker-end", "url(#__ct_head)");
    fgL.setAttribute("filter", "url(#__ct_glow)");
    arrowSvg.appendChild(fgL);
    if (label) drawPill((x1 + x2) * 0.5, (y1 + y2) * 0.5 - 12, label);
  }

  function formatScoreShort(mv) {
    if (!mv) return "";
    if (mv.bookName === "ChessDB") return mv.score > 20000 ? "DB Sát!" : "DB 3700";
    if (mv.type === "caro") return mv.evalText || (mv.score >= 45000 ? "Thắng!" : "Rapfi");
    if (mv.score > 40000) { var mIn = 50000 - mv.score; return (mIn > 0 && mIn < 200) ? ("Sát M" + mIn) : "Chiếu bí"; }
    if (mv.score < -40000) return "Nguy!";
    return (mv.score >= 0 ? "+" : "") + (mv.score / 100).toFixed(1);
  }

  function clearMoveTimers() { while (state.moveTimers.length) clearTimeout(state.moveTimers.pop()); }

  function executeMove(mv, sig) {
    if (!mv) return;
    clearMoveTimers();
    state.executedSig = sig || mv.sig || state.lastSig;
    if (mv.type === "caro") {
      var cc1 = getCaroCellCoords(mv.cell);
      if (!cc1 || !cc1.info.caroView || !cc1.info.caroView._isInputEnabled) return;
      var cv = cc1.info.caroView;
      var jx = cfg.humanMode ? ((Math.random() * 2 - 1) * 6) : 0, jy = cfg.humanMode ? ((Math.random() * 2 - 1) * 6) : 0;
      try { cv.handleTap({ x: cc1.uiX + jx, y: cc1.uiY + jy }); } catch (e) {}
      var gap = cfg.humanMode ? (240 + ((Math.random() * 220) | 0)) : 45;
      state.moveTimers.push(setTimeout(function () {
        if (!cv._isInputEnabled) { clearArrow(); return; }
        try { cv.handleTap({ x: cc1.uiX, y: cc1.uiY }); } catch (e) {}
        clearArrow(); state.bestMove = null;
      }, gap));
      return;
    }

    var facade = getFacade();
    if (!facade) return;
    var vf = engineToVIdx(mv.from, mv.flipped), vt = engineToVIdx(mv.to, mv.flipped);
    var dist = Math.abs(mv.to[0] - mv.from[0]) + Math.abs(mv.to[1] - mv.from[1]);
    var aimPause = cfg.humanMode ? (240 + dist * 32 + ((Math.random() * 220) | 0)) : 45;

    if (mv.mode === "cothe") {
      var pz = facade.retrieveProxy("PuzzleV2Proxy");
      if (!pz || pz.busy || pz.computerMove()) return;
      try { pz.preSuggestMove(); pz.touchAtCell(vf.vIdx); } catch (e) {}
      state.moveTimers.push(setTimeout(function () {
        if (pz.computerMove()) { clearArrow(); return; }
        try { pz.touchAtCell(vt.vIdx); } catch (e) {}
        clearArrow(); state.bestMove = null;
      }, aimPause));
      return;
    }

    var gp = facade.retrieveProxy("GamePlayProxy"), rm = facade.retrieveMediator("RoomSceneMediator");
    if (!gp || !gp._logic || !gp._logic.board || !rm) return;
    if (rm._svrPlayerIndex === -1 || rm._svrPlayerIndex !== rm._curTurnIndex) return;
    var srcCell = gp._logic.board.cells[vf.vIdx];
    if (!srcCell || !srcCell.piece || srcCell.piece.side !== gp._logic.playerTurn) {
      state.lastSig = ""; return;
    }
    try { gp.unselectCellIfNeeded(); gp.touchAtCell(vf.vIdx); } catch (e) {}
    state.moveTimers.push(setTimeout(function () {
      if (rm._svrPlayerIndex !== rm._curTurnIndex) { clearArrow(); return; }
      try { gp.touchAtCell(vt.vIdx); } catch (e) {}
      clearArrow(); state.bestMove = null;
    }, aimPause));
  }

  function scheduleAutoMove(mv, sig) {
    clearMoveTimers();
    var pause = cfg.humanMode ? (200 + ((Math.random() * 380) | 0)) : 30;
    state.moveTimers.push(setTimeout(function () {
      if (cfg.autoPlay && state.lastSig === sig && state.executedSig !== sig) executeMove(mv, sig);
    }, pause));
  }

  /* ================= SCENE LOOP + AUTO NATIVE ENGINE SWITCHER ================= */
  function pollScene() {
    if (!state.cc) { ensureCC(); return; }
    var info = getActiveSceneInfo();
    if (!info) return;
    var facade = getFacade();

    if (info.name === "RoomScene" && facade) {
      var gp = facade.retrieveProxy("GamePlayProxy");
      var rm = facade.retrieveMediator("RoomSceneMediator");
      var cp = facade.retrieveProxy("ContextProxy");
      var room = cp && cp.context ? cp.context.room : null;

      if (gp && gp._logic && room) {
        var preCoUp = gp._logic.gameMode === 2 || room.gameMode === 2;
        if (!preCoUp) switchNativeEngine("pikafish", false);
        else if (state.activeEngine !== "maskfish" && state.activeEngine !== "abjchess" && state.activeEngine !== "pikafish") {
          switchNativeEngine(cfg.jieqiEngine, false);
        }
      }

      if (!gp || !gp._logic || !rm || !room || room.status !== "playing") {
        if (state.search) cancelActiveSearch();
        clearArrow();
        state.mode = "cotuong"; state.myLogicSide = -1; state.ponder = null;
        if (state.lastSig !== "ROOM_WAIT") {
          state.lastSig = "ROOM_WAIT";
          state.pfHist = { roomId: -1, lastTurnId: -1, anchorFen: "", anchorSide: "w", moves: [], lastBoard: null };
          setModeBadge("Phòng chờ", false);
          setInfo("Sẵn sàng ARM64 (" + cfg.threads + "T · " + cfg.hashMb + "MB Hash)");
        }
        return;
      }

      var isCoUp = gp._logic.gameMode === 2 || room.gameMode === 2;
      var mName = isCoUp ? "coup" : "cotuong";
      if (state.mode !== mName) { state.mode = mName; setModeBadge(isCoUp ? "Cờ Úp" : "Cờ Tướng", true); }

      var isMyTurn = (rm._svrPlayerIndex !== -1 && rm._svrPlayerIndex === rm._curTurnIndex);
      if (!isMyTurn) {
        if (state.search) cancelActiveSearch();
        clearMoveTimers(); clearArrow(); state.bestMove = null;
        if (!isCoUp && state.myLogicSide !== -1 && gp._logic.board && gp._logic.board.cells) {
          var exOpp = extractBoardFromCells(gp._logic.board.cells, state.myLogicSide, false);
          if (exOpp) updatePfHistory(room.roomId || 0, room.turnId || 0, exOpp.board, false);
        }
        if (state.lastSig !== "OPP_" + room.turnId) {
          state.lastSig = "OPP_" + room.turnId;
          setModeBadge(isCoUp ? "Cờ Úp" : "Cờ Tướng", true);
          setInfo("Lượt đối thủ (Turn " + (room.turnId || "?") + ")");
        }
        if (!isCoUp && state.ponder && state.ponder.roomId === (room.roomId || 0)) startNativePonderIfArmed();
        return;
      }

      var myLogicSide = gp._logic.playerTurn;
      state.myLogicSide = myLogicSide;
      var ex = extractBoardFromCells(gp._logic.board.cells, myLogicSide, isCoUp);
      if (!ex) return;
      state.flipped = ex.flipped;
      if (!isCoUp) updatePfHistory(room.roomId || 0, room.turnId || 0, ex.board, true);

      var sig = "RM_" + (room.roomId || 0) + "_" + (room.turnId || 0) + "_" + ex.board.join("") + (ex.mys ? ex.mys.join("") : "");
      if (sig !== state.lastSig) {
        state.lastSig = sig; state.bestMove = null; clearMoveTimers();
        var myK = String(rm._svrPlayerIndex), oppK = myK === "0" ? "1" : "0";
        var cap0 = room.players && room.players[myK] ? room.players[myK].capturePiecesMap : null;
        var cap1 = room.players && room.players[oppK] ? room.players[oppK].capturePiecesMap : null;
        var allowed = isCoUp ? extractAllowedMovesFromLogic(gp._logic, myLogicSide, ex.flipped) : null;
        var budgetInfo = computeAdaptiveBudget(cfg.thinkMs, room, myK, false);
        setModeBadge((isCoUp ? "Cờ Úp" : "Cờ Tướng") + " (Lượt bạn)", true);
        setInfo("ARM64 tính (" + cfg.threads + "T · " + (budgetInfo.ms / 1000).toFixed(1) + "s)...");
        startNativeXQSearch(ex.board, ex.mys, ex.flipped, isCoUp, false, cap0, cap1, sig, ex.hiddenCnt, allowed, budgetInfo, room.roomId || 0);
      } else if (state.bestMove && state.bestMove.type === "xq" && cfg.showArrow) {
        drawOverlay(state.bestMove, formatScoreShort(state.bestMove));
      }
      return;
    }

    if (info.name === "PuzzleScene" && facade) {
      switchNativeEngine("pikafish", false);
      if (state.mode !== "cothe") {
        cancelActiveSearch(); clearMoveTimers(); clearArrow();
        state.mode = "cothe"; state.lastSig = ""; state.bestMove = null;
        setModeBadge("Cờ Thế", true);
      }
      var pz = facade.retrieveProxy("PuzzleV2Proxy");
      if (!pz) return;
      if (pz.result !== -1 || pz.busy || pz.computerMove()) {
        if (state.search) cancelActiveSearch();
        clearArrow();
        if (state.lastSig !== "PZ_WAIT") { state.lastSig = "PZ_WAIT"; setInfo(pz.result !== -1 ? "Xong Cờ Thế!" : "Máy đang đi..."); }
        return;
      }
      var pzBoardVO = pz.getBoard();
      var exPz = pzBoardVO ? extractBoardFromCells(pzBoardVO.cells, pz.userSide, false) : null;
      if (!exPz) return;
      state.flipped = exPz.flipped;
      var pSig = "PZ_" + pz.currentPuzzleId + "_" + exPz.board.join("");
      if (pSig !== state.lastSig) {
        state.lastSig = pSig; state.bestMove = null; clearMoveTimers();
        setModeBadge("Cờ Thế (Lượt bạn)", true);
        startNativeXQSearch(exPz.board, null, exPz.flipped, false, true, null, null, pSig, 0, null, cfg.thinkMs, 0);
      } else if (state.bestMove && state.bestMove.type === "xq" && cfg.showArrow) {
        drawOverlay(state.bestMove, formatScoreShort(state.bestMove));
      }
      return;
    }

    if (info.name === "CaroScene" && info.caroView) {
      switchNativeEngine("rapfi", false);
      if (state.mode !== "caro") {
        cancelActiveSearch(); clearMoveTimers(); clearArrow();
        state.mode = "caro"; state.lastSig = ""; state.bestMove = null;
        setModeBadge("Cờ Caro", true);
      }
      var cv = info.caroView;
      if (!cv._isInputEnabled) {
        if (state.rapfiJob) cancelActiveSearch();
        clearArrow();
        if (state.lastSig !== "CARO_WAIT") { state.lastSig = "CARO_WAIT"; setInfo("Chờ đối thủ đi (Caro)..."); }
        return;
      }
      var cells = new Array(225);
      for (var ci = 0; ci < 225; ci++) cells[ci] = 0;
      var cntX = 0, cntO = 0;
      cv._mapStones.forEach(function (node, cellIdx) {
        if (cellIdx >= 0 && cellIdx < 225 && node) {
          var sp = node.getComponent(info.cc.Sprite);
          var isX = sp && sp.spriteFrame === cv.xStoneFrame;
          cells[cellIdx] = isX ? 1 : 2;
          if (isX) cntX++; else cntO++;
        }
      });
      var myStone = cntX <= cntO ? 1 : 2;
      var cSig = "CARO_" + cells.join("") + "_" + myStone;
      if (cSig !== state.lastSig) {
        state.lastSig = cSig; state.bestMove = null; clearMoveTimers();
        setModeBadge("Cờ Caro (Lượt bạn)", true);
        startNativeCaroSearch(cells, myStone, cSig);
      } else if (state.bestMove && state.bestMove.type === "caro" && cfg.showArrow) {
        drawOverlay(state.bestMove, formatScoreShort(state.bestMove));
      }
      return;
    }

    if (state.mode !== "idle") {
      cancelActiveSearch(); clearMoveTimers(); clearArrow();
      state.mode = "idle"; state.lastSig = ""; state.bestMove = null; state.ponder = null;
      setModeBadge(facade ? "Sẵn sàng 4 Lõi ARM64" : "Đang tải...", !!facade);
      setInfo("Vào bàn → tự bật Pikafish / Maskfish / AB-JChess / Rapfi");
    } else if (facade && state.lastSig !== "READY") {
      state.lastSig = "READY";
      setModeBadge("Sẵn sàng 4 Lõi ARM64", true);
      setInfo("ULTRA MAX: 6T Lazy SMP · 512MB Hash · Ponder thật");
    }
  }
  setInterval(pollScene, 220);

  /* ================= ULTRA MAX WHITE & OCEAN BLUE DRAGGABLE UI ================= */
  function buildUI() {
    var style = document.createElement("style");
    style.textContent =
      "#__ct_panel{position:fixed;z-index:2147483647;width:254px;background:rgba(255,255,255,0.97);" +
      "color:#0f172a;border:1.5px solid #38bdf8;border-radius:14px;overflow:hidden;" +
      "box-shadow:0 8px 26px rgba(2,132,199,0.32);font:11.5px/1.3 -apple-system,system-ui,sans-serif;" +
      "user-select:none;-webkit-user-select:none;touch-action:none}" +
      "#__ct_hdr{background:linear-gradient(135deg,#0284c7,#1d4ed8);color:#fff;padding:7px 9px;" +
      "display:flex;justify-content:space-between;align-items:center;touch-action:none}" +
      "#__ct_hdr .t1{font-weight:800;font-size:12px;display:block;line-height:1.1}" +
      "#__ct_hdr .t2{font-size:9.5px;opacity:0.92;font-weight:600}" +
      "#__ct_body{padding:7px 8px 8px;background:#f8fbff}" +
      ".ct_row{display:flex;gap:4px;margin-bottom:5px;align-items:center}" +
      ".ct_btn{flex:1;border:1px solid #bae6fd;background:#fff;color:#0369a1;border-radius:8px;" +
      "padding:5px 3px;font-weight:700;font-size:10.4px;min-height:28px}" +
      ".ct_btn.on{background:linear-gradient(135deg,#0284c7,#2563eb);color:#fff;border-color:#0284c7}" +
      ".ct_btn.hot{background:linear-gradient(135deg,#f97316,#dc2626);color:#fff;border-color:#ea580c}" +
      ".ct_btn.go{background:#e0f2fe;color:#0369a1;border-color:#38bdf8}" +
      ".ct_sl{background:#fff;border:1px solid #dbeafe;border-radius:8px;padding:4px 7px;margin-bottom:4px}" +
      ".ct_slt{display:flex;justify-content:space-between;font-size:10.3px;font-weight:700;color:#1e3a8a;margin-bottom:1px}" +
      ".ct_slv{color:#0284c7}" +
      ".ct_rng{width:100%;accent-color:#0284c7;height:17px;margin:0}" +
      "#__ct_info{background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:5px 7px;" +
      "color:#0f172a;font-size:10.4px;margin-bottom:5px;min-height:28px}" +
      "#__ct_badge,#__ct_eng{font-size:9.3px;font-weight:800;padding:2px 6px;border-radius:8px;background:#e0f2fe;color:#0369a1;white-space:nowrap}" +
      "#__ct_mini{position:fixed;z-index:2147483647;display:none;background:linear-gradient(135deg,#ffffff,#e0f2fe);" +
      "color:#0284c7;border:2px solid #0284c7;border-radius:20px;padding:6px 11px;font:800 11.5px -apple-system,sans-serif;" +
      "box-shadow:0 5px 16px rgba(2,132,199,0.34);touch-action:none}";
    document.head.appendChild(style);

    var panel = document.createElement("div");
    panel.id = "__ct_panel";
    var initX = cfg.posX !== null ? cfg.posX : Math.max(6, window.innerWidth - 262);
    var initY = Math.max(12, Math.min(window.innerHeight - 100, cfg.posY || 16));
    panel.style.left = initX + "px"; panel.style.top = initY + "px";

    panel.innerHTML =
      '<div id="__ct_hdr">' +
        '<div><span class="t1">CAXENLO ULTRA MAX · ARM64</span><span class="t2">Tác giả: Caxenlo · 4 Lõi C++</span></div>' +
        '<button id="__ct_min" style="background:rgba(255,255,255,0.24);color:#fff;border:0;border-radius:7px;width:26px;height:24px;font-weight:900">—</button>' +
      '</div>' +
      '<div id="__ct_body">' +
        '<div class="ct_row" style="justify-content:space-between;margin-bottom:4px">' +
          '<span id="__ct_badge">Đang nối game...</span>' +
          '<span id="__ct_eng">Chờ vào bàn...</span>' +
        '</div>' +
        '<div id="__ct_info">4 Lõi ARM64: Pikafish · Maskfish · ABJ · Rapfi</div>' +
        '<div class="ct_row">' +
          '<button id="__ct_b_auto" class="ct_btn">AUTO: TẮT</button>' +
          '<button id="__ct_b_arr" class="ct_btn on">Gợi ý: BẬT</button>' +
        '</div>' +
        '<div class="ct_row">' +
          '<button id="__ct_b_hum" class="ct_btn">Tự nhiên: TẮT</button>' +
          '<button id="__ct_b_go" class="ct_btn go">Đánh ngay</button>' +
        '</div>' +
        '<div class="ct_row">' +
          '<button id="__ct_b_turbo" class="ct_btn hot">🔥 Turbo 10s</button>' +
          '<button id="__ct_b_jq" class="ct_btn on">Úp: Maskfish</button>' +
        '</div>' +
        '<div class="ct_row">' +
          '<button id="__ct_b_pon" class="ct_btn on">Ponder: BẬT</button>' +
          '<button id="__ct_b_srv" class="ct_btn">UCI Xa</button>' +
          '<button id="__ct_b_url" class="ct_btn" style="flex:0.6">URL</button>' +
          '<button id="__ct_b_rel" class="ct_btn" style="flex:0.45">↻</button>' +
        '</div>' +
        '<div class="ct_sl">' +
          '<div class="ct_slt"><span>ELO (Gợi ý + Auto)</span><span id="__ct_ev" class="ct_slv"></span></div>' +
          '<input id="__ct_er" class="ct_rng" type="range" min="1200" max="3500" step="100">' +
        '</div>' +
        '<div class="ct_sl">' +
          '<div class="ct_slt"><span>Thời gian nghĩ</span><span id="__ct_sv" class="ct_slv"></span></div>' +
          '<input id="__ct_sr" class="ct_rng" type="range" min="400" max="15000" step="200">' +
        '</div>' +
        '<div class="ct_sl">' +
          '<div class="ct_slt"><span>Luồng CPU A16 (Lazy SMP)</span><span id="__ct_tv" class="ct_slv"></span></div>' +
          '<input id="__ct_tr" class="ct_rng" type="range" min="1" max="6" step="1">' +
        '</div>' +
        '<div class="ct_sl" style="margin-bottom:0">' +
          '<div class="ct_slt"><span>Hash TT (RAM Native)</span><span id="__ct_hv" class="ct_slv"></span></div>' +
          '<input id="__ct_hr" class="ct_rng" type="range" min="64" max="1024" step="64">' +
        '</div>' +
      '</div>';

    var mini = document.createElement("div");
    mini.id = "__ct_mini";
    mini.textContent = "Caxenlo";
    mini.style.left = initX + "px"; mini.style.top = initY + "px";
    document.body.appendChild(panel);
    document.body.appendChild(mini);

    panel.addEventListener("touchstart", function (e) { e.stopPropagation(); }, false);
    panel.addEventListener("click", function (e) { e.stopPropagation(); }, false);

    function makeTouchDrag(handle, targetEl, onTap) {
      var drag = false, moved = false, sx = 0, sy = 0, ox = 0, oy = 0;
      handle.addEventListener("touchstart", function (e) {
        if (e.target && e.target.id === "__ct_min") return;
        if (!e.touches || !e.touches[0]) return;
        e.stopPropagation(); drag = true; moved = false;
        sx = e.touches[0].clientX; sy = e.touches[0].clientY;
        ox = parseFloat(targetEl.style.left) || 0; oy = parseFloat(targetEl.style.top) || 0;
      }, { passive: false });
      window.addEventListener("touchmove", function (e) {
        if (!drag || !e.touches || !e.touches[0]) return;
        e.preventDefault();
        var dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
        var w = targetEl.offsetWidth || 90, h = targetEl.offsetHeight || 36;
        var nx = Math.max(4, Math.min(window.innerWidth - w - 4, ox + dx));
        var ny = Math.max(4, Math.min(window.innerHeight - h - 4, oy + dy));
        targetEl.style.left = nx + "px"; targetEl.style.top = ny + "px";
        cfg.posX = Math.round(nx); cfg.posY = Math.round(ny);
      }, { passive: false });
      window.addEventListener("touchend", function () {
        if (!drag) return;
        drag = false;
        if (moved) {
          panel.style.left = targetEl.style.left; panel.style.top = targetEl.style.top;
          mini.style.left = targetEl.style.left; mini.style.top = targetEl.style.top;
          saveCfg();
        } else if (onTap) onTap();
      });
    }

    function setVis(v) { state.panelVisible = v; panel.style.display = v ? "block" : "none"; mini.style.display = v ? "none" : "block"; }
    makeTouchDrag(document.getElementById("__ct_hdr"), panel, null);
    makeTouchDrag(mini, mini, function () { setVis(true); });
    document.getElementById("__ct_min").onclick = function (e) { e.stopPropagation(); setVis(false); };

    var bAuto = document.getElementById("__ct_b_auto");
    var bArr = document.getElementById("__ct_b_arr");
    var bHum = document.getElementById("__ct_b_hum");
    var bGo = document.getElementById("__ct_b_go");
    var bTurbo = document.getElementById("__ct_b_turbo");
    var bJq = document.getElementById("__ct_b_jq");
    var bPon = document.getElementById("__ct_b_pon");
    var bSrv = document.getElementById("__ct_b_srv");
    var bUrl = document.getElementById("__ct_b_url");
    var bRel = document.getElementById("__ct_b_rel");
    var eR = document.getElementById("__ct_er"), eV = document.getElementById("__ct_ev");
    var sR = document.getElementById("__ct_sr"), sV = document.getElementById("__ct_sv");
    var tR = document.getElementById("__ct_tr"), tV = document.getElementById("__ct_tv");
    var hR = document.getElementById("__ct_hr"), hV = document.getElementById("__ct_hv");

    function syncUI() {
      bAuto.textContent = cfg.autoPlay ? "AUTO: BẬT" : "AUTO: TẮT";
      bAuto.className = cfg.autoPlay ? "ct_btn on" : "ct_btn";
      bArr.textContent = cfg.showArrow ? "Gợi ý: BẬT" : "Gợi ý: TẮT";
      bArr.className = cfg.showArrow ? "ct_btn on" : "ct_btn";
      bHum.textContent = cfg.humanMode ? "Tự nhiên: BẬT" : "Tự nhiên: TẮT";
      bHum.className = cfg.humanMode ? "ct_btn on" : "ct_btn";
      bJq.textContent = cfg.jieqiEngine === "maskfish" ? "Úp: Maskfish" : "Úp: AB-JChess";
      bPon.textContent = cfg.ponder ? "Ponder: BẬT" : "Ponder: TẮT";
      bPon.className = cfg.ponder ? "ct_btn on" : "ct_btn";
      bSrv.className = cfg.remoteUci ? "ct_btn on" : "ct_btn";
      eR.value = cfg.elo; eV.textContent = cfg.elo >= 3500 ? "3500 (THẦN CỜ)" : String(cfg.elo);
      sR.value = cfg.thinkMs; sV.textContent = (cfg.thinkMs / 1000).toFixed(1) + "s";
      tR.value = cfg.threads; tV.textContent = cfg.threads + "/6 luồng";
      hR.value = cfg.hashMb; hV.textContent = cfg.hashMb + " MB";
    }
    syncUI();

    function forceReThink() { state.lastSig = ""; state.executedSig = ""; pollScene(); }

    bAuto.onclick = function () {
      cfg.autoPlay = !cfg.autoPlay; saveCfg(); syncUI();
      if (cfg.autoPlay && state.bestMove && state.executedSig !== state.lastSig) scheduleAutoMove(state.bestMove, state.lastSig);
    };
    bArr.onclick = function () {
      cfg.showArrow = !cfg.showArrow; saveCfg(); syncUI();
      if (cfg.showArrow && state.bestMove) drawOverlay(state.bestMove, formatScoreShort(state.bestMove));
      else clearArrow();
    };
    bHum.onclick = function () { cfg.humanMode = !cfg.humanMode; saveCfg(); syncUI(); };
    bGo.onclick = function () { if (state.bestMove) executeMove(state.bestMove, state.lastSig); };
    bTurbo.onclick = function () { state.turboNext = true; forceReThink(); };
    bJq.onclick = function () {
      cfg.jieqiEngine = cfg.jieqiEngine === "maskfish" ? "abjchess" : "maskfish";
      saveCfg(); syncUI();
      if (state.mode === "coup") { switchNativeEngine(cfg.jieqiEngine, false); if (!cfg.autoPlay) forceReThink(); }
    };
    bPon.onclick = function () { cfg.ponder = !cfg.ponder; saveCfg(); syncUI(); if (!cfg.ponder) stopPonderNative(); };
    bSrv.onclick = function () {
      var u = window.prompt("Nhập WebSocket Server UCI (để trống = chạy 100% chip A16):", cfg.remoteUci || "");
      if (u !== null) { cfg.remoteUci = u.trim(); saveCfg(); syncUI(); nativeCall({ action: "setRemote", url: cfg.remoteUci }); }
    };
    bUrl.onclick = function () { nativeCall({ action: "openUrlPrompt" }); };
    bRel.onclick = function () { nativeCall({ action: "reload" }); };
    eR.oninput = function () { cfg.elo = parseInt(eR.value, 10); saveCfg(); syncUI(); };
    eR.onchange = function () { if (!cfg.autoPlay) forceReThink(); };
    sR.oninput = function () { cfg.thinkMs = parseInt(sR.value, 10); saveCfg(); syncUI(); };
    sR.onchange = function () { if (!cfg.autoPlay) forceReThink(); };
    tR.oninput = function () { cfg.threads = parseInt(tR.value, 10); saveCfg(); syncUI(); };
    tR.onchange = function () { if (state.activeEngine !== "none") switchNativeEngine(state.activeEngine, true); };
    hR.oninput = function () { cfg.hashMb = parseInt(hR.value, 10); saveCfg(); syncUI(); };
    hR.onchange = function () { if (state.activeEngine !== "none") switchNativeEngine(state.activeEngine, true); };

    return { setVis: setVis, syncUI: syncUI };
  }

  ui = buildUI();
  updateEnginePill(state.engStatus, "load");
  function setModeBadge(text, ok) {
    var el = document.getElementById("__ct_badge");
    if (!el) return;
    el.textContent = text;
    el.style.background = ok ? "#dbeafe" : "#fef3c7";
    el.style.color = ok ? "#1d4ed8" : "#b45309";
  }
  function setInfo(html) {
    var el = document.getElementById("__ct_info");
    if (el) el.innerHTML = html;
  }

  window.__CT_CAXENLO_IOS__ = { state: state, cfg: cfg, togglePanel: function () { ui.setVis(!state.panelVisible); } };
})();
