// language: JavaScript, file: engine.js, target: browser + Node (pure, no DOM)
// Self-contained 0x88 chess engine: movegen, make/unmake, zobrist, alpha-beta
// with TT, null-move, LMR, quiescence, iterative deepening, time budget.
(function (root) {
  'use strict';

  const WHITE = 1, BLACK = -1;
  const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
  const F_NORMAL = 0, F_DOUBLE = 1, F_EP = 2, F_CASTLE = 3;

  const N_OFF = [33, 31, 18, 14, -33, -31, -18, -14];
  const B_OFF = [17, 15, -17, -15];
  const R_OFF = [16, -16, 1, -1];
  const K_OFF = [17, 16, 15, 1, -1, -15, -16, -17];

  const CASTLE_MASK = new Int8Array(128).fill(15);
  CASTLE_MASK[4] &= ~3;    // e1
  CASTLE_MASK[0] &= ~2;    // a1
  CASTLE_MASK[7] &= ~1;    // h1
  CASTLE_MASK[116] &= ~12; // e8
  CASTLE_MASK[112] &= ~8;  // a8
  CASTLE_MASK[119] &= ~4;  // h8

  const MATE = 100000;
  const INF = 1000000;

  // ---- deterministic zobrist ----
  let seed = 0x2545f491;
  function rnd32() {
    seed ^= seed << 13; seed |= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5; seed |= 0;
    return seed | 0;
  }
  const Z = { piece: [], side: 0, castle: new Int32Array(16), ep: new Int32Array(8) };
  for (let i = 0; i < 12; i++) {
    const row = new Int32Array(128);
    for (let s = 0; s < 128; s++) row[s] = rnd32();
    Z.piece.push(row);
  }
  Z.side = rnd32();
  for (let i = 0; i < 16; i++) Z.castle[i] = rnd32();
  for (let i = 0; i < 8; i++) Z.ep[i] = rnd32();

  function pieceIndex(p) {
    const t = p > 0 ? p : -p;
    return p > 0 ? t - 1 : t + 5;
  }
  const pType = (p) => (p > 0 ? p : -p);
  const SQ_NAMES = [];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) SQ_NAMES[r * 16 + f] = 'abcdefgh'[f] + (r + 1);
  function sqFromName(s) { return ('abcdefgh'.indexOf(s[0])) + (s.charCodeAt(1) - 49) * 16; }
  function sqName(sq) { return SQ_NAMES[sq]; }

  function encode(from, to, promo, flags) {
    return from | (to << 7) | ((promo || 0) << 14) | ((flags || 0) << 17);
  }
  function mFrom(m) { return m & 127; }
  function mTo(m) { return (m >> 7) & 127; }
  function mPromo(m) { return (m >> 14) & 7; }
  function mFlags(m) { return (m >> 17) & 3; }

  function moveToUci(m) {
    const p = mPromo(m);
    return sqName(mFrom(m)) + sqName(mTo(m)) + (p ? ' pnbrq'[p] : '');
  }
  function uciToMove(pos, uci) {
    if (!uci || uci.length < 4) return 0;
    const from = sqFromName(uci.slice(0, 2));
    const to = sqFromName(uci.slice(2, 4));
    const promoCh = uci.length > 4 ? ' pnbrq'.indexOf(uci[4].toLowerCase()) : 0;
    const moves = pos.genMoves(false, true);
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (mFrom(m) === from && mTo(m) === to) {
        const pr = mPromo(m);
        if (pr && promoCh && pr === promoCh) {
          const pos2 = pos.clone();
          pos2.makeMove(m);
          if (!pos2.isAttacked(pos2.kingSq[pos2.side === 1 ? 1 : 0], pos2.side)) return m;
          continue;
        }
        if (pr && !promoCh && pr === Q) {
          const pos2 = pos.clone();
          pos2.makeMove(m);
          if (!pos2.isAttacked(pos2.kingSq[pos2.side === 1 ? 1 : 0], pos2.side)) return m;
        }
        if (!pr && !promoCh) {
          const pos2 = pos.clone();
          pos2.makeMove(m);
          if (!pos2.isAttacked(pos2.kingSq[pos2.side === 1 ? 1 : 0], pos2.side)) return m;
        }
      }
    }
    return 0;
  }

  // =====================================================================
  // Position
  // =====================================================================
  class Position {
    constructor(fen) {
      this.board = new Int8Array(128);
      this.side = WHITE;
      this.castling = 0;
      this.ep = -1;
      this.half = 0;
      this.full = 1;
      this.hash = 0;
      this.kingSq = [4, 116];
      this.undoStack = [];
      this.historyKeys = []; // position hashes for repetition
      if (fen) this.loadFEN(fen); else this.loadFEN('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    }

    clone() {
      const c = new Position(this.getFEN());
      c.undoStack = this.undoStack.slice();
      c.historyKeys = this.historyKeys.slice();
      return c;
    }

    loadFEN(fen) {
      const parts = fen.trim().split(/\s+/);
      const rows = parts[0].split('/');
      this.board.fill(0);
      this.undoStack = [];
      this.historyKeys = [];
      for (let r = 0; r < 8; r++) {
        const rank = 7 - r;
        let f = 0;
        for (const ch of rows[r] || '8') {
          if (ch >= '1' && ch <= '8') { f += +ch; continue; }
          const lower = ch.toLowerCase();
          const type = ' pnbrqk'.indexOf(lower);
          if (type > 0 && f < 8) {
            const p = ch === lower ? -type : type;
            const sq = rank * 16 + f;
            this.board[sq] = p;
            if (type === K) this.kingSq[ch === lower ? 1 : 0] = sq;
          }
          f++;
        }
      }
      this.side = (parts[1] || 'w') === 'b' ? BLACK : WHITE;
      this.castling = 0;
      const cr = parts[2] || '-';
      if (cr.includes('K')) this.castling |= 1;
      if (cr.includes('Q')) this.castling |= 2;
      if (cr.includes('k')) this.castling |= 4;
      if (cr.includes('q')) this.castling |= 8;
      this.ep = (parts[3] && parts[3] !== '-') ? sqFromName(parts[3]) : -1;
      this.half = parts[4] ? +parts[4] : 0;
      this.full = parts[5] ? +parts[5] : 1;
      this.hash = this.computeHash();
      this.historyKeys.push(this.hash);
      return this;
    }

    computeHash() {
      let h = 0;
      for (let sq = 0; sq < 128; sq++) {
        if (sq & 0x88) continue;
        const p = this.board[sq];
        if (p) h ^= Z.piece[pieceIndex(p)][sq];
      }
      if (this.side === BLACK) h ^= Z.side;
      h ^= Z.castle[this.castling];
      if (this.ep !== -1) h ^= Z.ep[this.ep & 7];
      return h;
    }

    getFEN() {
      let out = '';
      for (let rank = 7; rank >= 0; rank--) {
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          const p = this.board[rank * 16 + f];
          if (!p) { empty++; continue; }
          if (empty) { out += empty; empty = 0; }
          const t = pType(p);
          const ch = ' pnbrqk'[t];
          out += p > 0 ? ch.toUpperCase() : ch;
        }
        if (empty) out += empty;
        if (rank) out += '/';
      }
      let cr = '';
      if (this.castling & 1) cr += 'K';
      if (this.castling & 2) cr += 'Q';
      if (this.castling & 4) cr += 'k';
      if (this.castling & 8) cr += 'q';
      return out + (this.side === WHITE ? ' w ' : ' b ') + (cr || '-') + ' ' +
        (this.ep !== -1 ? sqName(this.ep) : '-') + ' ' + this.half + ' ' + this.full;
    }

    // true if square is attacked by side 'by' (WHITE or BLACK)
    isAttacked(sq, by) {
      const b = this.board;
      if (by === WHITE) {
        // white pawn attacks upward: attacker at sq-15 or sq-17
        let s = sq - 17; if (!(s & 0x88) && b[s] === P) return true;
        s = sq - 15; if (!(s & 0x88) && b[s] === P) return true;
      } else {
        let s = sq + 17; if (!(s & 0x88) && b[s] === -P) return true;
        s = sq + 15; if (!(s & 0x88) && b[s] === -P) return true;
      }
      const kn = by * N, kg = by * K, bi = by * B, rk = by * R, qn = by * Q;
      for (let i = 0; i < 8; i++) {
        const s = sq + N_OFF[i];
        if (!(s & 0x88) && b[s] === kn) return true;
      }
      for (let i = 0; i < 8; i++) {
        const s = sq + K_OFF[i];
        if (!(s & 0x88) && b[s] === kg) return true;
      }
      for (let i = 0; i < 4; i++) {
        let s = sq + B_OFF[i];
        while (!(s & 0x88)) {
          const p = b[s];
          if (p) { if (p === bi || p === qn) return true; break; }
          s += B_OFF[i];
        }
      }
      for (let i = 0; i < 4; i++) {
        let s = sq + R_OFF[i];
        while (!(s & 0x88)) {
          const p = b[s];
          if (p) { if (p === rk || p === qn) return true; break; }
          s += R_OFF[i];
        }
      }
      return false;
    }

    inCheck(side) {
      return this.isAttacked(this.kingSq[side === WHITE ? 0 : 1], -side);
    }

    // Generate pseudo-legal moves. capturesOnly for quiescence, legalOnly for root use.
    genMoves(capturesOnly, legalOnly) {
      const b = this.board, us = this.side, them = -us;
      const moves = [];
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const sq = r * 16 + f;
          const p = b[sq];
          if (!p || (p > 0 ? WHITE : BLACK) !== us) continue;
          const t = pType(p);

          if (t === P) {
            const dir = us === WHITE ? 16 : -16;
            const startRank = us === WHITE ? 1 : 6;
            const promoRank = us === WHITE ? 7 : 0;
            const to = sq + dir;
            if (!capturesOnly && b[to] === 0) {
              if ((to >> 4) === promoRank) {
                moves.push(encode(sq, to, Q, 0), encode(sq, to, R, 0), encode(sq, to, B, 0), encode(sq, to, N, 0));
              } else {
                moves.push(encode(sq, to, 0, 0));
                if (r === startRank) {
                  const to2 = sq + 2 * dir;
                  if (b[to2] === 0) moves.push(encode(sq, to2, 0, F_DOUBLE));
                }
              }
            }
            for (const dc of [dir - 1, dir + 1]) {
              const tc = sq + dc;
              if (tc & 0x88) continue;
              const tp = b[tc];
              if (tp && (tp > 0 ? WHITE : BLACK) === them) {
                if ((tc >> 4) === promoRank) {
                  moves.push(encode(sq, tc, Q, 0), encode(sq, tc, R, 0), encode(sq, tc, B, 0), encode(sq, tc, N, 0));
                } else {
                  moves.push(encode(sq, tc, 0, 0));
                }
              } else if (tc === this.ep && this.ep !== -1) {
                moves.push(encode(sq, tc, 0, F_EP));
              }
            }
            continue;
          }

          if (t === N || t === K) {
            const offs = t === N ? N_OFF : K_OFF;
            for (let i = 0; i < 8; i++) {
              const to = sq + offs[i];
              if (to & 0x88) continue;
              const tp = b[to];
              if (tp && (tp > 0 ? WHITE : BLACK) === us) continue;
              if (capturesOnly && !tp) continue;
              moves.push(encode(sq, to, 0, 0));
            }
            continue;
          }

          // sliding: B, R, Q
          const dirs = t === B ? B_OFF : t === R ? R_OFF : K_OFF;
          const nd = t === Q ? 8 : 4;
          for (let i = 0; i < nd; i++) {
            let to = sq + dirs[i];
            while (!(to & 0x88)) {
              const tp = b[to];
              if (tp) {
                if ((tp > 0 ? WHITE : BLACK) === them) moves.push(encode(sq, to, 0, 0));
                break;
              }
              if (!capturesOnly) moves.push(encode(sq, to, 0, 0));
              to += dirs[i];
            }
          }
        }
      }

      // castling
      if (!capturesOnly) {
        if (us === WHITE) {
          if ((this.castling & 1) && b[5] === 0 && b[6] === 0 &&
              !this.isAttacked(4, BLACK) && !this.isAttacked(5, BLACK) && !this.isAttacked(6, BLACK))
            moves.push(encode(4, 6, 0, F_CASTLE));
          if ((this.castling & 2) && b[1] === 0 && b[2] === 0 && b[3] === 0 &&
              !this.isAttacked(4, BLACK) && !this.isAttacked(3, BLACK) && !this.isAttacked(2, BLACK))
            moves.push(encode(4, 2, 0, F_CASTLE));
        } else {
          if ((this.castling & 4) && b[117] === 0 && b[118] === 0 &&
              !this.isAttacked(116, WHITE) && !this.isAttacked(117, WHITE) && !this.isAttacked(118, WHITE))
            moves.push(encode(116, 118, 0, F_CASTLE));
          if ((this.castling & 8) && b[113] === 0 && b[114] === 0 && b[115] === 0 &&
              !this.isAttacked(116, WHITE) && !this.isAttacked(115, WHITE) && !this.isAttacked(114, WHITE))
            moves.push(encode(116, 114, 0, F_CASTLE));
        }
      }

      if (!legalOnly) return moves;
      const legal = [];
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        this.makeMove(m);
        const mover = -this.side;
        if (!this.isAttacked(this.kingSq[mover === WHITE ? 0 : 1], this.side)) legal.push(m);
        this.unmakeMove();
      }
      return legal;
    }

    makeMove(m) {
      const from = mFrom(m), to = mTo(m), promo = mPromo(m), flags = mFlags(m);
      const b = this.board, us = this.side;
      const piece = b[from];
      const captured = b[to];
      this.undoStack.push({ m, captured, castling: this.castling, ep: this.ep, half: this.half, hash: this.hash, nullMove: false });

      let h = this.hash;
      if (captured) {
        b[to] = 0;
        h ^= Z.piece[pieceIndex(captured)][to];
      }
      b[from] = 0;
      h ^= Z.piece[pieceIndex(piece)][from];
      b[to] = piece;
      h ^= Z.piece[pieceIndex(piece)][to];

      if (flags === F_EP) {
        const capSq = to + (us === WHITE ? -16 : 16);
        const cp = b[capSq];
        b[capSq] = 0;
        if (cp) h ^= Z.piece[pieceIndex(cp)][capSq];
      }
      if (promo) {
        h ^= Z.piece[pieceIndex(piece)][to];
        const np = us === WHITE ? promo : -promo;
        b[to] = np;
        h ^= Z.piece[pieceIndex(np)][to];
      }
      if (flags === F_CASTLE) {
        let rf, rt;
        if (to === 6) { rf = 7; rt = 5; }
        else if (to === 2) { rf = 0; rt = 3; }
        else if (to === 118) { rf = 119; rt = 117; }
        else { rf = 112; rt = 115; }
        const rook = b[rf];
        b[rf] = 0; b[rt] = rook;
        h ^= Z.piece[pieceIndex(rook)][rf] ^ Z.piece[pieceIndex(rook)][rt];
      }

      h ^= Z.castle[this.castling];
      this.castling &= CASTLE_MASK[from] & CASTLE_MASK[to];
      h ^= Z.castle[this.castling];

      if (this.ep !== -1) h ^= Z.ep[this.ep & 7];
      this.ep = flags === F_DOUBLE ? (from + to) >> 1 : -1;
      if (this.ep !== -1) h ^= Z.ep[this.ep & 7];

      if (pType(piece) === P || captured || flags === F_EP) this.half = 0; else this.half++;
      if (us === BLACK) this.full++;
      if (pType(piece) === K) this.kingSq[us === WHITE ? 0 : 1] = to;

      this.side = -us;
      h ^= Z.side;
      this.hash = h;
      this.historyKeys.push(h);
    }

    unmakeMove() {
      const u = this.undoStack.pop();
      if (!u) return;
      if (u.nullMove) {
        this.side = -this.side;
        this.ep = u.ep;
        this.hash = u.hash;
        this.historyKeys.pop();
        return;
      }
      const m = u.m, from = mFrom(m), to = mTo(m), promo = mPromo(m), flags = mFlags(m);
      const b = this.board;
      this.side = -this.side;
      const us = this.side;
      this.castling = u.castling;
      this.ep = u.ep;
      this.half = u.half;
      this.hash = u.hash;
      if (us === BLACK) this.full--;
      this.historyKeys.pop();

      if (promo) {
        b[from] = us === WHITE ? P : -P;
      } else {
        b[from] = b[to];
      }
      if (flags === F_EP) {
        const capSq = to + (us === WHITE ? -16 : 16);
        b[capSq] = us === WHITE ? -P : P;
        b[to] = 0;
      } else {
        b[to] = u.captured || 0;
      }
      if (flags === F_CASTLE) {
        let rf, rt;
        if (to === 6) { rf = 7; rt = 5; }
        else if (to === 2) { rf = 0; rt = 3; }
        else if (to === 118) { rf = 119; rt = 117; }
        else { rf = 112; rt = 115; }
        b[rf] = b[rt];
        b[rt] = 0;
      }
      const moved = b[from];
      if (pType(moved) === K) this.kingSq[us === WHITE ? 0 : 1] = from;
    }

    makeNull() {
      this.undoStack.push({ nullMove: true, ep: this.ep, hash: this.hash });
      let h = this.hash;
      if (this.ep !== -1) h ^= Z.ep[this.ep & 7];
      this.ep = -1;
      this.side = -this.side;
      h ^= Z.side;
      this.hash = h;
      this.historyKeys.push(h);
    }

    unmakeNull() {
      const u = this.undoStack.pop();
      this.side = -this.side;
      this.ep = u.ep;
      this.hash = u.hash;
      this.historyKeys.pop();
    }

    isRepetition() {
      const h = this.hash;
      const keys = this.historyKeys;
      let found = 0;
      for (let i = keys.length - 2; i >= 0 && i >= keys.length - 1 - this.half; i -= 2) {
        if (keys[i] === h) { found++; if (found >= 2) return true; }
      }
      return false;
    }

    perft(depth) {
      if (depth === 0) return 1;
      let nodes = 0;
      const moves = this.genMoves(false, true);
      if (depth === 1) return moves.length;
      for (let i = 0; i < moves.length; i++) {
        this.makeMove(moves[i]);
        nodes += this.perft(depth - 1);
        this.unmakeMove();
      }
      return nodes;
    }

    // Returns 'checkmate' | 'stalemate' | 'fifty' | 'repetition' | 'playing'
    status() {
      const legal = this.genMoves(false, true);
      if (legal.length === 0) return this.inCheck(this.side) ? 'checkmate' : 'stalemate';
      if (this.half >= 100) return 'fifty';
      if (this.isRepetition()) return 'repetition';
      return 'playing';
    }
  }

  // =====================================================================
  // Evaluation (tables indexed visual: 0 = a8 ... 63 = h1)
  // =====================================================================
  const VAL_MG = [0, 100, 320, 330, 500, 900, 0];
  const VAL_EG = [0, 120, 320, 340, 540, 950, 0];
  const PHASE_W = [0, 0, 1, 1, 2, 4, 0];

  const PST_P_MG = [
    0, 0, 0, 0, 0, 0, 0, 0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0
  ];
  const PST_P_EG = [
    0, 0, 0, 0, 0, 0, 0, 0,
    90, 90, 90, 90, 90, 90, 90, 90,
    55, 55, 55, 55, 55, 55, 55, 55,
    35, 35, 35, 35, 35, 35, 35, 35,
    22, 22, 22, 22, 22, 22, 22, 22,
    12, 12, 12, 12, 12, 12, 12, 12,
    8, 8, 8, 8, 8, 8, 8, 8,
    0, 0, 0, 0, 0, 0, 0, 0
  ];
  const PST_N = [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50
  ];
  const PST_B = [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20
  ];
  const PST_R = [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0
  ];
  const PST_Q = [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20
  ];
  const PST_K_MG = [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20
  ];
  const PST_K_EG = [
    -50, -40, -30, -20, -20, -30, -40, -50,
    -30, -20, -10, 0, 0, -10, -20, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -30, 0, 0, 0, 0, -30, -30,
    -50, -30, -30, -30, -30, -30, -30, -50
  ];
  const PST_PASSED_MG = [0, 5, 15, 30, 55, 95, 150, 0];
  const PST_PASSED_EG = [0, 10, 22, 40, 70, 115, 190, 0];

  function evaluate(pos) {
    const b = pos.board;
    let mg = 0, eg = 0, phase = 0;
    const wpFile = [0, 0, 0, 0, 0, 0, 0, 0], bpFile = [0, 0, 0, 0, 0, 0, 0, 0];
    const wPawns = [], bPawns = [], wRooks = [], bRooks = [];
    let wBish = 0, bBish = 0;

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const sq = r * 16 + f;
        const p = b[sq];
        if (!p) continue;
        const t = pType(p);
        const white = p > 0;
        const vi = (7 - r) * 8 + f;
        const ti = white ? vi : (vi ^ 56);
        const sgn = white ? 1 : -1;
        let m, e;
        switch (t) {
          case P: m = VAL_MG[P] + PST_P_MG[ti]; e = VAL_EG[P] + PST_P_EG[ti]; if (white) { wPawns.push(sq); wpFile[f]++; } else { bPawns.push(sq); bpFile[f]++; } break;
          case N: m = VAL_MG[N] + PST_N[ti]; e = VAL_EG[N] + PST_N[ti]; break;
          case B: m = VAL_MG[B] + PST_B[ti]; e = VAL_EG[B] + PST_B[ti]; if (white) wBish++; else bBish++; break;
          case R: m = VAL_MG[R] + PST_R[ti]; e = VAL_EG[R] + PST_R[ti]; if (white) wRooks.push(sq); else bRooks.push(sq); break;
          case Q: m = VAL_MG[Q] + PST_Q[ti]; e = VAL_EG[Q] + PST_Q[ti]; break;
          default: m = PST_K_MG[ti]; e = PST_K_EG[ti];
        }
        mg += sgn * m; eg += sgn * e;
        phase += PHASE_W[t];
      }
    }
    if (wBish >= 2) { mg += 28; eg += 42; }
    if (bBish >= 2) { mg -= 28; eg -= 42; }

    for (let i = 0; i < wPawns.length; i++) {
      const sq = wPawns[i], r = sq >> 4, f = sq & 7;
      if (wpFile[f] > 1) { mg -= 10; eg -= 16; }
      if ((f === 0 || wpFile[f - 1] === 0) && (f === 7 || wpFile[f + 1] === 0)) { mg -= 14; eg -= 12; }
      let passed = true;
      for (let j = 0; j < bPawns.length; j++) {
        const bs = bPawns[j];
        if ((bs >> 4) > r && Math.abs((bs & 7) - f) <= 1) { passed = false; break; }
      }
      if (passed) { mg += PST_PASSED_MG[r]; eg += PST_PASSED_EG[r]; }
    }
    for (let i = 0; i < bPawns.length; i++) {
      const sq = bPawns[i], r = sq >> 4, f = sq & 7;
      if (bpFile[f] > 1) { mg += 10; eg += 16; }
      if ((f === 0 || bpFile[f - 1] === 0) && (f === 7 || bpFile[f + 1] === 0)) { mg += 14; eg += 12; }
      let passed = true;
      for (let j = 0; j < wPawns.length; j++) {
        const ws = wPawns[j];
        if ((ws >> 4) < r && Math.abs((ws & 7) - f) <= 1) { passed = false; break; }
      }
      if (passed) { const rr = 7 - r; mg -= PST_PASSED_MG[rr]; eg -= PST_PASSED_EG[rr]; }
    }
    for (let i = 0; i < wRooks.length; i++) {
      const f = wRooks[i] & 7;
      if (wpFile[f] === 0) { if (bpFile[f] === 0) { mg += 18; eg += 10; } else { mg += 9; eg += 5; } }
    }
    for (let i = 0; i < bRooks.length; i++) {
      const f = bRooks[i] & 7;
      if (bpFile[f] === 0) { if (wpFile[f] === 0) { mg -= 18; eg -= 10; } else { mg -= 9; eg -= 5; } }
    }

    if (phase > 24) phase = 24;
    const score = Math.round((mg * phase + eg * (24 - phase)) / 24);
    return pos.side === WHITE ? score : -score;
  }

  function now() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }

  // =====================================================================
  // Search
  // =====================================================================
  const TT_EXACT = 1, TT_LOWER = 2, TT_UPPER = 3;
  const MAX_PLY = 64;

  class Searcher {
    constructor() {
      this.tt = new Map();
      this.killers = new Int32Array(MAX_PLY * 2);
      this.history = new Int32Array(128 * 128);
      this.nodes = 0;
      this.stopped = false;
      this.deadline = 0;
      this.rootTop = [];
      this.reduce = true; // late move reductions on; disabled for exact-probe passes
    }

    reset() {
      this.tt.clear();
      this.history.fill(0);
    }

    checkTime() {
      if ((++this.nodes & 1023) === 0 && now() >= this.deadline) this.stopped = true;
    }

    quiesce(pos, alpha, beta, ply) {
      this.checkTime();
      if (this.stopped) return 0;
      if (ply >= MAX_PLY - 1) return evaluate(pos);
      const stand = evaluate(pos);
      if (stand >= beta) return stand;
      if (stand > alpha) alpha = stand;

      const moves = pos.genMoves(true, false);
      const b = pos.board;
      const scored = [];
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        const victim = b[mTo(m)];
        const vt = victim ? pType(victim) : (mFlags(m) === F_EP ? P : 0);
        const att = pType(b[mFrom(m)]);
        scored.push([m, (victim ? 1000000 + VAL_MG[vt] * 10 - VAL_MG[att] : 0) + (mPromo(m) ? 500000 + mPromo(m) : 0)]);
      }
      scored.sort((x, y) => y[1] - x[1]);

      const us = pos.side;
      for (let i = 0; i < scored.length; i++) {
        const m = scored[i][0];
        // delta pruning on clearly losing captures
        const victim = b[mTo(m)];
        if (!mPromo(m) && stand + VAL_MG[victim ? pType(victim) : P] + 200 < alpha) continue;
        pos.makeMove(m);
        if (pos.isAttacked(pos.kingSq[us === WHITE ? 0 : 1], -us)) { pos.unmakeMove(); continue; }
        const score = -this.quiesce(pos, -beta, -alpha, ply + 1);
        pos.unmakeMove();
        if (this.stopped) return 0;
        if (score >= beta) return score;
        if (score > alpha) alpha = score;
      }
      return alpha;
    }

    negamax(pos, depth, alpha, beta, ply) {
      this.checkTime();
      if (this.stopped) return 0;
      if (ply > 0) {
        if (pos.isRepetition() || pos.half >= 100) return 0;
      }
      const alphaOrig = alpha;
      const entry = this.tt.get(pos.hash);
      let ttMove = 0;
      if (entry) {
        ttMove = entry.move;
        if (entry.depth >= depth && ply > 0) {
          if (entry.flag === TT_EXACT) return entry.score;
          if (entry.flag === TT_LOWER && entry.score >= beta) return entry.score;
          if (entry.flag === TT_UPPER && entry.score <= alpha) return entry.score;
        }
      }
      if (depth <= 0) return this.quiesce(pos, alpha, beta, ply);

      const inCheck = pos.inCheck(pos.side);

      // null-move pruning (skip in check / pawn endings)
      if (!inCheck && depth >= 3 && ply > 0 && beta < MATE - 500 && this.hasNonPawn(pos)) {
        pos.makeNull();
        const score = -this.negamax(pos, depth - 3, -beta, -beta + 1, ply + 1);
        pos.unmakeNull();
        if (this.stopped) return 0;
        if (score >= beta) return beta;
      }

      const moves = pos.genMoves(false, false);
      const b = pos.board;
      const k1 = this.killers[ply * 2], k2 = this.killers[ply * 2 + 1];
      const scored = [];
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        let s;
        if (m === ttMove) s = 3000000;
        else {
          const victim = b[mTo(m)];
          const isCap = victim !== 0 || mFlags(m) === F_EP;
          if (isCap) {
            const vt = victim ? pType(victim) : P;
            s = 2000000 + VAL_MG[vt] * 10 - VAL_MG[pType(b[mFrom(m)])];
          } else if (mPromo(m)) s = 1800000 + mPromo(m);
          else if (m === k1) s = 1500000;
          else if (m === k2) s = 1400000;
          else s = this.history[mFrom(m) * 128 + mTo(m)];
        }
        scored.push([m, s]);
      }
      scored.sort((x, y) => y[1] - x[1]);

      const us = pos.side;
      let bestScore = -INF, bestMove = 0, legal = 0, idx = 0;

      for (let i = 0; i < scored.length; i++) {
        const m = scored[i][0];
        const isQuiet = b[mTo(m)] === 0 && mFlags(m) !== F_EP && !mPromo(m);
        pos.makeMove(m);
        if (pos.isAttacked(pos.kingSq[us === WHITE ? 0 : 1], -us)) { pos.unmakeMove(); continue; }
        legal++;

        let score;
        if (idx === 0) {
          score = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1);
        } else {
          let red = 0;
          if (this.reduce && depth >= 3 && idx >= 4 && isQuiet && !inCheck) red = 1 + (idx >= 12 && depth >= 5 ? 1 : 0);
          score = -this.negamax(pos, depth - 1 - red, -alpha - 1, -alpha, ply + 1);
          if (score > alpha && red > 0) score = -this.negamax(pos, depth - 1, -alpha - 1, -alpha, ply + 1);
          if (score > alpha && score < beta) score = -this.negamax(pos, depth - 1, -beta, -alpha, ply + 1);
        }
        pos.unmakeMove();
        idx++;
        if (this.stopped) return 0;

        if (score > bestScore) { bestScore = score; bestMove = m; }
        if (score > alpha) alpha = score;
        if (alpha >= beta) {
          if (isQuiet) {
            if (this.killers[ply * 2] !== m) {
              this.killers[ply * 2 + 1] = this.killers[ply * 2];
              this.killers[ply * 2] = m;
            }
            this.history[mFrom(m) * 128 + mTo(m)] += depth * depth;
          }
          break;
        }
      }

      if (legal === 0) return inCheck ? -MATE + ply : 0;

      if (this.tt.size > 250000) this.tt.clear();
      const flag = bestScore <= alphaOrig ? TT_UPPER : bestScore >= beta ? TT_LOWER : TT_EXACT;
      this.tt.set(pos.hash, { depth, score: bestScore, flag, move: bestMove });
      return bestScore;
    }

    hasNonPawn(pos) {
      const b = pos.board;
      for (let sq = 0; sq < 128; sq++) {
        if (sq & 0x88) continue;
        const p = b[sq];
        if (p) {
          const t = pType(p);
          if (t !== P && t !== K) return true;
        }
      }
      return false;
    }

    extractPv(pos, firstMove, maxLen) {
      const pv = [];
      if (!firstMove) return pv;
      const p = pos.clone();
      let m = firstMove;
      for (let i = 0; i < maxLen && m; i++) {
        const legal = p.genMoves(false, true);
        if (!legal.includes(m)) break;
        pv.push(moveToUci(m));
        p.makeMove(m);
        const e = this.tt.get(p.hash);
        m = e ? e.move : 0;
        if (p.status() !== 'playing') break;
      }
      return pv;
    }

    // search(pos, {movetime, maxDepth}) -> result
    search(pos, opts) {
      opts = opts || {};
      const movetime = Math.max(20, opts.movetime || 800);
      const maxDepth = Math.min(opts.maxDepth || 64, MAX_PLY - 4);
      const start = now();
      this.deadline = start + movetime;
      this.nodes = 0;
      this.stopped = false;
      this.reduce = true;
      this.killers.fill(0);
      // age history
      for (let i = 0; i < this.history.length; i++) this.history[i] >>= 2;

      const status = pos.status();
      if (status !== 'playing') {
        return { uci: null, move: 0, score: 0, mate: 0, depth: 0, nodes: 0, timeMs: 0, pv: [], top: [], near: [], forced: false, status };
      }
      let rootMoves = pos.genMoves(false, true);
      if (rootMoves.length === 1) {
        const only = moveToUci(rootMoves[0]);
        return { uci: only, move: rootMoves[0], score: 0, mate: 0, depth: 0, nodes: 0, timeMs: now() - start, pv: [only], top: [{ uci: only, score: 0 }], near: [{ uci: only, score: 0 }], forced: true, status };
      }

      let bestMove = 0, bestScore = 0, completed = 0, pv = [];
      let top = [];
      let prevBest = 0;

      for (let depth = 1; depth <= maxDepth; depth++) {
        // order root: previous best first, then history/static
        const scored = rootMoves.map((m) => {
          let s = m === prevBest ? 1e9 : (this.history[mFrom(m) * 128 + mTo(m)] + (pos.board[mTo(m)] ? 100000 + VAL_MG[pType(pos.board[mTo(m)])] * 10 : 0));
          return [m, s];
        });
        scored.sort((a, b) => b[1] - a[1]);
        rootMoves = scored.map((x) => x[0]);

        let iterBest = 0, iterScore = -INF, alpha = -INF;
        const iterScores = [];
        let first = true;
        for (let i = 0; i < rootMoves.length; i++) {
          const m = rootMoves[i];
          pos.makeMove(m);
          let score;
          if (first) {
            score = -this.negamax(pos, depth - 1, -INF, -alpha, 1);
            first = false;
          } else {
            score = -this.negamax(pos, depth - 1, -alpha - 1, -alpha, 1);
            if (score > alpha) score = -this.negamax(pos, depth - 1, -INF, -alpha, 1);
          }
          pos.unmakeMove();
          if (this.stopped) break;
          iterScores.push({ uci: moveToUci(m), score });
          if (score > iterScore) { iterScore = score; iterBest = m; }
          if (score > alpha) alpha = score;
        }
        if (this.stopped) {
          if (depth === 1 && iterBest) { bestMove = iterBest; bestScore = iterScore; top = iterScores.slice(); }
          break;
        }
        completed = depth;
        bestMove = iterBest;
        bestScore = iterScore;
        prevBest = iterBest;
        top = iterScores.sort((a, b) => b.score - a.score);
        pv = this.extractPv(pos, bestMove, 10);
        if (Math.abs(bestScore) > MATE - 1000) break; // mate found
        if (now() >= this.deadline - 2) break;
      }

      if (!bestMove && rootMoves.length) { bestMove = rootMoves[0]; pv = [moveToUci(bestMove)]; }

      // Near-best set for variety. During PVS the root records bounds for non-best moves (a
      // fail-low only proves "not better than alpha"), so `top` cannot tell 0 from -200. Probe
      // every other root move at the completed depth with a null window just below
      // bestScore - NEAR_MARGIN: a fail-high proves the move sits within the margin. Runs on a
      // small reserved time slice; anything unprobed is simply left out of the list.
      const NEAR_MARGIN = 14;
      const near = bestMove ? [{ uci: moveToUci(bestMove), score: bestScore }] : [];
      if (bestMove && completed >= 1 && Math.abs(bestScore) < MATE - 1000 && rootMoves.length > 1) {
        const threshold = bestScore - NEAR_MARGIN;
        const reserve = Math.min(70, Math.max(15, Math.floor(movetime * 0.08)));
        this.deadline = now() + reserve;
        this.stopped = false;
        const recorded = new Map(top.map((t) => [t.uci, t.score]));
        const order = rootMoves
          .filter((m) => m !== bestMove)
          .sort((a, b) => {
            const sa = recorded.has(moveToUci(a)) ? recorded.get(moveToUci(a)) : -INF;
            const sb = recorded.has(moveToUci(b)) ? recorded.get(moveToUci(b)) : -INF;
            return sb - sa;
          });
        this.reduce = false; // LMR can understate a quiet move by a pawn's fraction; probes go exact
        for (const m of order) {
          if (this.stopped) break;
          pos.makeMove(m);
          // parent window [threshold - 1, threshold] maps to child window [-threshold, -threshold + 1]
          const probe = -this.negamax(pos, completed - 1, -threshold, -threshold + 1, 1);
          pos.unmakeMove();
          if (this.stopped) break;
          if (probe >= threshold) near.push({ uci: moveToUci(m), score: probe });
        }
        this.reduce = true;
        this.stopped = false;
        near.sort((a, b) => b.score - a.score);
      }

      let mate = 0;
      if (Math.abs(bestScore) > MATE - 1000) {
        mate = bestScore > 0 ? Math.ceil((MATE - bestScore) / 2) : -Math.ceil((MATE + bestScore) / 2);
      }
      return {
        uci: bestMove ? moveToUci(bestMove) : null,
        move: bestMove,
        score: bestScore,
        mate,
        depth: completed,
        nodes: this.nodes,
        timeMs: Math.round(now() - start),
        pv,
        top,
        near,
        forced: false,
        status: 'playing'
      };
    }
  }

  root.VantaChess = { Position, Searcher, evaluate, WHITE, BLACK, P, N, B, R, Q, K, MATE, INF, sqName, sqFromName, moveToUci, uciToMove, mFrom, mTo, mPromo, mFlags, encode };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.VantaChess;
})(typeof globalThis !== 'undefined' ? globalThis : this);
