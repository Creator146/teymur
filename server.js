'use strict';
const express = require('express');
const http    = require('http');
const { Server } = require('socket.io');
const path    = require('path');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { cors: { origin: '*' }, pingTimeout: 20000 });
app.use(express.static(path.join(__dirname)));

// ─── CONSTANTS ────────────────────────────────────────────────────────────────
const TILE = 48;
const COLS = 44;
const ROWS = 30;
const T = { EMPTY:0, WALL:1, WINDOW:2, GEN:3, HOOK:4, EXIT:5, BUSH:6, PALLET:7, DOOR:8 };

// Pallet types
const PT = { GOD:0, SAFE:1, UNSAFE:2 };

// Speeds
const SURV_SPEED     = 2.7;
const SURV_INJ_SPD   = 2.0;
const SURV_BOOST_SPD = 3.6;
const SURV_BOOST_DUR = 120;
const KILL_SPEED     = 3.5;
const KILL_CARRY     = 2.9;
const BOT_SPEED      = 2.5;
const BOT_FLEE_SPD   = 2.8;
const SURV_R         = 12;
const KILL_R         = 14;
const HIT_RANGE      = 56;
const VAULT_RANGE    = 46;
const INTERACT_R     = 60;   // wider pallet drop range
const FLEE_RANGE     = 220;
const HIT_CD         = 65;
const VAULT_CD_SURV  = 38;
const VAULT_CD_KILL  = 90;
const STUN_VAULT     = 30;
const STUN_PALLET    = 70;
const GEN_TICKS      = 480;
const EXIT_TICKS     = 260;
const HOOK_STAGE_TICKS = 1800;
const ENDURANCE_DUR    = 120;
const CARRY_WIGGLE     = 600;
const WIGGLE_THRESH    = 220;
const SCRATCH_INTERVAL = 18;
const SCRATCH_LIFE     = 480;
const MAX_SCRATCHES    = 80;

// ─── MAP ─────────────────────────────────────────────────────────────────────
// Pallet definitions: {r, c, type}
// Layout: 2 GOD, 5 SAFE, 10 UNSAFE = 17 total
// Each pallet has clear loop space around it (2+ open tiles on each side)
const PALLET_DEFS = [
  // ── GOD PALLETS (2) ── perfect distance-makers, wide open space
  { r:14, c:21, type:PT.GOD },   // center map, wide corridor crossing
  { r:6,  c:21, type:PT.GOD },   // top corridor center

  // ── SAFE PALLETS (5) ── good loops, buildings with windows nearby
  { r:6,  c:16, type:PT.SAFE },  // top-left corridor near window
  { r:6,  c:27, type:PT.SAFE },  // top-right corridor near window
  { r:22, c:16, type:PT.SAFE },  // bottom-left corridor near window
  { r:22, c:27, type:PT.SAFE },  // bottom-right corridor near window
  { r:14, c:8,  type:PT.SAFE },  // left side corridor

  // ── UNSAFE PALLETS (10) ── risky, luck-based, open areas
  { r:1,  c:7,  type:PT.UNSAFE },
  { r:1,  c:21, type:PT.UNSAFE },
  { r:1,  c:35, type:PT.UNSAFE },
  { r:28, c:7,  type:PT.UNSAFE },
  { r:28, c:21, type:PT.UNSAFE },
  { r:28, c:35, type:PT.UNSAFE },
  { r:7,  c:15, type:PT.UNSAFE },
  { r:7,  c:28, type:PT.UNSAFE },
  { r:21, c:15, type:PT.UNSAFE },
  { r:21, c:28, type:PT.UNSAFE },
];

function buildMap() {
  const m = new Uint8Array(ROWS * COLS).fill(T.EMPTY);
  const s  = (r,c,t) => { if(r>=0&&r<ROWS&&c>=0&&c<COLS) m[r*COLS+c]=t; };
  const row = (r,c1,c2,t) => { for(let c=c1;c<=c2;c++) s(r,c,t); };
  const col = (c,r1,r2,t) => { for(let r=r1;r<=r2;r++) s(r,c,t); };
  const box = (r1,c1,r2,c2) => {
    row(r1,c1,c2,T.WALL); row(r2,c1,c2,T.WALL);
    col(c1,r1,r2,T.WALL); col(c2,r1,r2,T.WALL);
  };
  const d2h = (r,c) => { s(r,c,T.DOOR); s(r,c+1,T.DOOR); };
  const d2v = (r,c) => { s(r,c,T.DOOR); s(r+1,c,T.DOOR); };

  row(0,0,COLS-1,T.WALL); row(ROWS-1,0,COLS-1,T.WALL);
  col(0,0,ROWS-1,T.WALL); col(COLS-1,0,ROWS-1,T.WALL);
  [20,21,22,23].forEach(c=>{ s(0,c,T.EXIT); s(ROWS-1,c,T.EXIT); });

  // Building A top-left
  box(2,2,11,14); d2h(2,7); d2h(11,7); d2v(5,2); d2v(8,2); d2v(5,14); d2v(8,14);
  s(2,4,T.WINDOW);s(2,11,T.WINDOW);s(11,4,T.WINDOW);s(11,11,T.WINDOW);
  s(4,2,T.WINDOW);s(4,14,T.WINDOW);s(9,2,T.WINDOW);s(9,14,T.WINDOW);
  row(6,3,13,T.WALL); s(6,7,T.WINDOW); d2h(6,9);
  s(4,8,T.GEN); s(9,5,T.HOOK);

  // Building B top-right
  box(2,29,11,41); d2h(2,34); d2h(11,34); d2v(5,29); d2v(8,29); d2v(5,41); d2v(8,41);
  s(2,31,T.WINDOW);s(2,38,T.WINDOW);s(11,31,T.WINDOW);s(11,38,T.WINDOW);
  s(4,29,T.WINDOW);s(4,41,T.WINDOW);s(9,29,T.WINDOW);s(9,41,T.WINDOW);
  row(6,30,40,T.WALL); s(6,34,T.WINDOW); d2h(6,36);
  s(4,35,T.GEN); s(9,32,T.HOOK);

  // Building C bottom-left
  box(18,2,27,14); d2h(18,7); d2h(27,7); d2v(21,2); d2v(24,2); d2v(21,14); d2v(24,14);
  s(18,4,T.WINDOW);s(18,11,T.WINDOW);s(27,4,T.WINDOW);s(27,11,T.WINDOW);
  s(20,2,T.WINDOW);s(20,14,T.WINDOW);s(25,2,T.WINDOW);s(25,14,T.WINDOW);
  row(22,3,13,T.WALL); s(22,7,T.WINDOW); d2h(22,9);
  s(20,8,T.GEN); s(25,5,T.HOOK);

  // Building D bottom-right
  box(18,29,27,41); d2h(18,34); d2h(27,34); d2v(21,29); d2v(24,29); d2v(21,41); d2v(24,41);
  s(18,31,T.WINDOW);s(18,38,T.WINDOW);s(27,31,T.WINDOW);s(27,38,T.WINDOW);
  s(20,29,T.WINDOW);s(20,41,T.WINDOW);s(25,29,T.WINDOW);s(25,41,T.WINDOW);
  row(22,30,40,T.WALL); s(22,34,T.WINDOW); d2h(22,36);
  s(20,35,T.GEN); s(25,32,T.HOOK);

  // Center structure
  box(12,17,17,26); d2h(12,21); d2h(17,21); d2v(14,17); d2v(14,26);
  s(12,19,T.WINDOW);s(12,24,T.WINDOW);s(17,19,T.WINDOW);s(17,24,T.WINDOW);
  s(13,17,T.WINDOW);s(13,26,T.WINDOW);s(16,17,T.WINDOW);s(16,26,T.WINDOW);
  s(14,21,T.GEN); s(15,23,T.HOOK);

  // Corridors
  row(6,15,28,T.WALL); d2h(6,19); d2h(6,23); s(6,17,T.WINDOW); s(6,26,T.WINDOW);
  row(22,15,28,T.WALL); d2h(22,19); d2h(22,23); s(22,17,T.WINDOW); s(22,26,T.WINDOW);
  col(8,12,17,T.WALL); d2v(14,8); s(12,8,T.WINDOW); s(17,8,T.WINDOW);
  col(35,12,17,T.WALL); d2v(14,35); s(12,35,T.WINDOW); s(17,35,T.WINDOW);

  // Place pallets
  for (const pd of PALLET_DEFS) {
    if (pd.r>=0&&pd.r<ROWS&&pd.c>=0&&pd.c<COLS&&m[pd.r*COLS+pd.c]===T.EMPTY)
      s(pd.r, pd.c, T.PALLET);
  }

  // Bushes
  [[1,10],[1,11],[1,32],[1,33],[28,10],[28,11],[28,32],[28,33],
   [14,3],[14,4],[14,39],[14,40],[10,20],[10,21],[10,22],[10,23],[19,20],[19,21],[19,22],[19,23]]
    .forEach(([r,c])=>{ if(m[r*COLS+c]===T.EMPTY) s(r,c,T.BUSH); });

  return m;
}

const MAP = buildMap();

// ─── PHYSICS ─────────────────────────────────────────────────────────────────
function isSolid(map, px, py, pallets) {
  const c = Math.floor(px/TILE), r = Math.floor(py/TILE);
  if (c<0||c>=COLS||r<0||r>=ROWS) return true;
  const t = map[r*COLS+c];
  if (t===T.WALL) return true;
  if ([T.DOOR,T.EMPTY,T.BUSH,T.EXIT].includes(t)) return false;
  if (t===T.WINDOW) return true;
  if (t===T.PALLET) return pallets[r+','+c] !== false;
  return false;
}

function collisionPoints(x, y, R) {
  // 8 points around the entity circle for collision
  return [
    [x-R, y-R],[x+R, y-R],[x-R, y+R],[x+R, y+R],
    [x,   y-R],[x,   y+R],[x-R, y  ],[x+R, y  ]
  ];
}

function isStuck(map, x, y, R, pallets) {
  return collisionPoints(x, y, R).some(([px,py])=>isSolid(map,px,py,pallets));
}

function unstuck(map, e, R, pallets) {
  // Try to push entity out of any wall it's overlapping
  const cx=Math.floor(e.x/TILE), cy=Math.floor(e.y/TILE);
  for (let dr=-1;dr<=1;dr++) for (let dc=-1;dc<=1;dc++) {
    if(dr===0&&dc===0) continue;
    const r=cy+dr, c=cx+dc;
    if(r<0||r>=ROWS||c<0||c>=COLS) continue;
    const t=map[r*COLS+c];
    if(t!==T.WALL&&t!==T.WINDOW&&!(t===T.PALLET&&pallets[r+','+c]!==false)) continue;
    // Push away from this solid tile center
    const tx=c*TILE+TILE/2, ty=r*TILE+TILE/2;
    const dx=e.x-tx, dy=e.y-ty, len=Math.hypot(dx,dy)||1;
    e.x += (dx/len)*2; e.y += (dy/len)*2;
  }
  // Hard clamp to map bounds
  e.x = Math.max(R+1, Math.min(COLS*TILE-R-1, e.x));
  e.y = Math.max(R+1, Math.min(ROWS*TILE-R-1, e.y));
}

function moveEntity(map, e, dx, dy, R, pallets) {
  const steps = 6; // more steps = smoother corner sliding
  for (let i=0; i<steps; i++) {
    const nx=e.x+dx/steps, ny=e.y+dy/steps;
    // Test X axis
    const okX = !collisionPoints(nx, e.y, R).some(([px,py])=>isSolid(map,px,py,pallets));
    if (okX) e.x = Math.max(R, Math.min(COLS*TILE-R, nx));
    // Test Y axis
    const okY = !collisionPoints(e.x, ny, R).some(([px,py])=>isSolid(map,px,py,pallets));
    if (okY) e.y = Math.max(R, Math.min(ROWS*TILE-R, ny));
  }
  // If somehow still stuck (e.g. spawned in wall), push out
  if (isStuck(map, e.x, e.y, R, pallets)) unstuck(map, e, R, pallets);
}

function nearestVaultable(map, x, y, range, pallets) {
  let best=null, bestD=range;
  for (let r=0;r<ROWS;r++) for (let c=0;c<COLS;c++) {
    const t = map[r*COLS+c];
    if (t!==T.WINDOW && t!==T.PALLET) continue;
    if (t===T.PALLET && pallets[r+','+c]===false) continue;
    const vx=c*TILE+TILE/2, vy=r*TILE+TILE/2;
    const d = Math.hypot(x-vx, y-vy);
    if (d<bestD) { bestD=d; best={r,c,vx,vy}; }
  }
  return best;
}

function doVault(e, v) {
  const ox=e.x-v.vx, oy=e.y-v.vy, len=Math.hypot(ox,oy)||1;
  const ex=v.vx-(ox/len)*52, ey=v.vy-(oy/len)*52;
  const R=12;
  const offsets=[[0,0],[0,-18],[0,18],[-18,0],[18,0],[-22,-22],[22,-22],[-22,22],[22,22]];
  for (const [ox2,oy2] of offsets) {
    const tx=ex+ox2, ty=ey+oy2;
    const pts=[[tx-R,ty-R],[tx+R,ty-R],[tx-R,ty+R],[tx+R,ty+R]];
    if (!pts.some(([px,py])=>isSolid(MAP,px,py,{}))) { e.x=tx; e.y=ty; return true; }
  }
  return false;
}

// ─── GAME ROOM ────────────────────────────────────────────────────────────────
class Room {
  constructor(id) {
    this.id = id;
    this.map = new Uint8Array(MAP);
    this.gens=[]; this.hooks=[]; this.exits=[]; this.pallets=[];
    for (let r=0;r<ROWS;r++) for (let c=0;c<COLS;c++) {
      const t = this.map[r*COLS+c];
      if (t===T.GEN)    this.gens.push({r,c,prog:0,done:false,repairing:false});
      if (t===T.HOOK)   this.hooks.push({r,c,occ:null});
      if (t===T.EXIT)   this.exits.push({r,c,prog:0,done:false});
    }
    // Build pallets from PALLET_DEFS with type info
    this.pallets = PALLET_DEFS
      .filter(pd=>pd.r>=0&&pd.r<ROWS&&pd.c>=0&&pd.c<COLS)
      .map(pd=>({ r:pd.r, c:pd.c, type:pd.type, standing:true }));
    this.palletMap = {};
    this.pallets.forEach(p => this.palletMap[p.r+','+p.c] = true);
    this.gensRepaired = 0;
    this.phase = 'playing';
    this.killer=null; this.survivor=null; this.bots=[]; this.allSurvivors=[];
    this.scratches = [];
    this.tick=0; this.iv=null;
  }

  spawnPos(i) {
    const spots=[[5*TILE+24,5*TILE+24],[9*TILE+24,9*TILE+24],[22*TILE+24,5*TILE+24],[22*TILE+24,36*TILE+24]];
    return spots[i%spots.length];
  }

  mkKiller(id) {
    return { id, x:22*TILE+24, y:14*TILE+24, hitCD:0, stunned:0, stunType:'', vaultCD:0,
             carrying:null, carryTimer:0, inp:{} };
  }

  mkSurv(id, isBot, botIdx) {
    const [x,y] = this.spawnPos(this.allSurvivors.length);
    return {
      id, x, y, hp:2, state:'alive', isBot, botIdx,
      hookCount:0, hookStage:0, hookTimer:0,
      boostTimer:0, endurance:false, enduranceTimer:0,
      vaultCD:0, actCD:0,
      wiggle:0, wigglePrev:false,
      scratchTimer:0,
      // Bot AI
      aiTarget:null, aiTimer:0, aiLx:x, aiLy:y, aiStuck:0, aiWx:0, aiWy:0,
      aiMode:'repair', aiRescueTarget:null, aiUnhookCD:0,
      // Bot loop AI
      aiLoopPhase:0,   // 0=approach pallet, 1=loop around, 2=drop
      aiLoopPallet:null,
      aiLoopTimer:0,
      inp:{}
    };
  }

  // survivorIds is an ARRAY of all real survivor socket IDs
  init(killerId, survivorIds) {
    this.killer      = this.mkKiller(killerId);
    this.realSurvivors = survivorIds.map((sid,i) => this.mkSurv(sid, false, -1));
    // Fill remaining slots with bots so total survivors = 4
    const botCount = Math.max(0, 4 - this.realSurvivors.length);
    this.bots        = Array.from({length:botCount},(_,i)=>this.mkSurv('bot'+i, true, i));
    this.allSurvivors = [...this.realSurvivors, ...this.bots];
    // Legacy compat: survivor = first real survivor
    this.survivor    = this.realSurvivors[0] || null;
  }

  start() { this.iv = setInterval(()=>this.update(), 1000/60); }
  stop()  { if(this.iv){clearInterval(this.iv);this.iv=null;} }

  applyInput(sid, inp) {
    if (this.killer?.id===sid) { this.killer.inp=inp; return; }
    // Check all real survivors
    for (const s of (this.realSurvivors||[])) {
      if (s.id===sid) { s.inp=inp; return; }
    }
  }

  update() {
    if (this.phase!=='playing') return;
    this.tick++;
    this.tickKiller();
    // Tick ALL real survivors
    for (const s of (this.realSurvivors||[])) this.tickSurvivor(s);
    this.bots.forEach(b=>this.tickBot(b));
    this.tickHooks();
    this.tickScratches();
    this.checkWin();
    if (this.tick%3===0) io.to(this.id).emit('S', this.getState());
  }

  // ── KILLER ──
  tickKiller() {
    const k=this.killer; if(!k) return;
    if (k.hitCD>0) k.hitCD--;
    if (k.vaultCD>0) k.vaultCD--;
    if (k.stunned>0) { k.stunned--; return; }
    const i=k.inp;
    let dx=0,dy=0;
    if(i.u)dy=-1; if(i.d)dy=1; if(i.l)dx=-1; if(i.r)dx=1;
    if(dx&&dy){dx*=.7071;dy*=.7071;}
    const spd = k.carrying ? KILL_CARRY : KILL_SPEED;
    moveEntity(this.map, k, dx*spd, dy*spd, KILL_R, this.palletMap);
    if (k.carrying) {
      const s=k.carrying; s.x=k.x; s.y=k.y-22; k.carryTimer++;
      const wn=s.inp.wiggle;
      if (wn&&!s.wigglePrev) s.wiggle++;
      s.wigglePrev=wn;
      if (s.wiggle>=WIGGLE_THRESH || k.carryTimer>=CARRY_WIGGLE) {
        s.state='injured'; s.hp=1; s.wiggle=0; s.wigglePrev=false;
        s.x=k.x+32; s.y=k.y; s.boostTimer=SURV_BOOST_DUR;
        k.carrying=null; k.carryTimer=0;
      }
    }
    if (i.hit && k.hitCD===0 && !k.carrying) {
      k.hitCD=HIT_CD;
      for (const s of this.allSurvivors) {
        if (['downed','hooked','dead','escaped','carried'].includes(s.state)) continue;
        if (Math.hypot(k.x-s.x, k.y-s.y)<HIT_RANGE) this.hitSurv(s);
      }
    }
    if (i.pickup && !k.carrying) {
      for (const s of this.allSurvivors) {
        if (s.state!=='downed') continue;
        if (Math.hypot(k.x-s.x, k.y-s.y)<HIT_RANGE+14) {
          k.carrying=s; k.carryTimer=0; s.state='carried'; s.wiggle=0; break;
        }
      }
    }
    if (i.hook && k.carrying) {
      for (const h of this.hooks) {
        if (h.occ) continue;
        const hx=h.c*TILE+TILE/2, hy=h.r*TILE+TILE/2;
        if (Math.hypot(k.x-hx, k.y-hy)<INTERACT_R) {
          const s=k.carrying; k.carrying=null; k.carryTimer=0;
          s.hookCount++; s.hookStage++;
          s.state='hooked'; s.hookTimer=HOOK_STAGE_TICKS;
          h.occ=s; s.x=hx; s.y=hy;
          io.to(this.id).emit('sfx',{n:'hook',x:hx,y:hy});
          break;
        }
      }
    }
      if (i.vault && k.vaultCD===0) {
        const v=nearestVaultable(this.map, k.x, k.y, VAULT_RANGE, this.palletMap);
        if (v) { if(doVault(k,v)){ k.vaultCD=VAULT_CD_KILL; io.to(this.id).emit('sfx',{n:'vault'}); } }
      }
  }

  hitSurv(s) {
    io.to(this.id).emit('sfx',{n:'hit',x:s.x,y:s.y});
    if (s.state==='alive') {
      s.state='injured'; s.hp=1; s.boostTimer=SURV_BOOST_DUR;
    } else if (s.state==='injured') {
      if (s.endurance) { s.endurance=false; s.enduranceTimer=0; s.boostTimer=SURV_BOOST_DUR; }
      else { s.state='downed'; s.hp=0; io.to(this.id).emit('sfx',{n:'down',x:s.x,y:s.y}); }
    }
  }

  // ── REAL SURVIVOR ──
  tickSurvivor(s) {
    if (!s||['dead','escaped'].includes(s.state)) return;
    if (s.vaultCD>0) s.vaultCD--;
    if (s.actCD>0)   s.actCD--;
    if (s.boostTimer>0) s.boostTimer--;
    if (s.enduranceTimer>0) { s.enduranceTimer--; if(s.enduranceTimer===0) s.endurance=false; }
    if (s.state==='carried'||s.state==='hooked') return;
    const i=s.inp;
    let dx=0,dy=0;
    if(i.u)dy=-1; if(i.d)dy=1; if(i.l)dx=-1; if(i.r)dx=1;
    if(dx&&dy){dx*=.7071;dy*=.7071;}
    if (s.state==='downed') { moveEntity(this.map,s,dx*.85,dy*.85,SURV_R,this.palletMap); return; }
    let spd = s.boostTimer>0 ? SURV_BOOST_SPD : s.state==='injured' ? SURV_INJ_SPD : SURV_SPEED;
    moveEntity(this.map,s,dx*spd,dy*spd,SURV_R,this.palletMap);
    if (dx!==0||dy!==0) this.tryLeaveScratches(s, dx, dy);

    if (i.vault && s.vaultCD===0) {
      const v=nearestVaultable(this.map,s.x,s.y,VAULT_RANGE,this.palletMap);
      if (v) { if(doVault(s,v)){s.vaultCD=VAULT_CD_SURV;io.to(this.id).emit('sfx',{n:'vault'});const k=this.killer;if(k&&Math.hypot(k.x-v.vx,k.y-v.vy)<80){k.stunned=STUN_VAULT;k.stunType='vault';io.to(this.id).emit('sfx',{n:'stun',x:k.x,y:k.y});}}}
    }
    // Pallet drop — wider range, immediate
    if (i.pallet && s.actCD===0) {
      const dropped = this.tryDropPallet(s.x, s.y);
      if (dropped) s.actCD=18;
    }
    if (i.action && s.actCD===0) {
      let acted=false;
      if (this.gensRepaired>=5) {
        for (const eg of this.exits) {
          if(eg.done) continue;
          const ex=eg.c*TILE+TILE/2, ey=eg.r*TILE+TILE/2;
          if(Math.hypot(s.x-ex,s.y-ey)<INTERACT_R+16){
            eg.prog++;acted=true;
            // Emit exit progress event for sound
            if(eg.prog===1) io.to(this.id).emit('sfx',{n:'exitOpen'});
            if(eg.prog>=EXIT_TICKS){
              eg.done=true;
              // Survivor walks off the map edge — escaped!
              s.state='escaped';
              io.to(this.id).emit('sfx',{n:'escaped'});
            }
            break;
          }
        }
      } else {
        for (const g of this.gens) {
          if(g.done) continue;
          if(Math.hypot(s.x-(g.c*TILE+TILE/2),s.y-(g.r*TILE+TILE/2))<INTERACT_R){
            g.prog++;g.repairing=true;acted=true;
            if(g.prog>=GEN_TICKS){g.done=true;g.repairing=false;this.gensRepaired++;io.to(this.id).emit('sfx',{n:'genDone',x:g.c*TILE+TILE/2,y:g.r*TILE+TILE/2});}
            else if(g.prog%90===0) io.to(this.id).emit('sfx',{n:'genSpark'});
            break;
          }
        }
      }
      if (!acted) for (const g of this.gens) g.repairing=false;
    } else {
      for (const g of this.gens) g.repairing=false;
    }
    if (i.unhook && s.actCD===0) {
      for (const h of this.hooks) {
        if(!h.occ||h.occ===s) continue;
        if(Math.hypot(s.x-(h.c*TILE+TILE/2),s.y-(h.r*TILE+TILE/2))<INTERACT_R){
          this.doUnhook(h, s); s.actCD=50; break;
        }
      }
    }
  }

  // Drop nearest standing pallet within range
  tryDropPallet(x, y) {
    let best=null, bestD=INTERACT_R;
    for (const p of this.pallets) {
      if (!p.standing) continue;
      const px=p.c*TILE+TILE/2, py=p.r*TILE+TILE/2;
      const d=Math.hypot(x-px, y-py);
      if(d<bestD){bestD=d;best=p;}
    }
    if (best) {
      best.standing=false;
      this.palletMap[best.r+','+best.c]=false;
      this.map[best.r*COLS+best.c]=T.EMPTY;
      const k=this.killer;
      if(k&&Math.hypot(k.x-(best.c*TILE+TILE/2),k.y-(best.r*TILE+TILE/2))<80){
        k.stunned=STUN_PALLET; k.stunType='pallet';
        io.to(this.id).emit('sfx',{n:'palletStun',x:k.x,y:k.y});
      }
      return true;
    }
    return false;
  }

  doUnhook(hook, rescuer) {
    const occ=hook.occ; hook.occ=null;
    occ.state='injured'; occ.hp=1;
    occ.endurance=true; occ.enduranceTimer=ENDURANCE_DUR;
    occ.boostTimer=SURV_BOOST_DUR;
    occ.x=hook.c*TILE+TILE/2+32; occ.y=hook.r*TILE+TILE/2;
  }

  tryLeaveScratches(s, dx, dy) {
    s.scratchTimer++;
    if (s.scratchTimer < SCRATCH_INTERVAL) return;
    s.scratchTimer=0;
    this.scratches.push({ x:s.x, y:s.y, angle:Math.atan2(dy,dx), life:SCRATCH_LIFE, maxLife:SCRATCH_LIFE });
    if (this.scratches.length > MAX_SCRATCHES) this.scratches.shift();
  }

  tickScratches() {
    for (let i=this.scratches.length-1;i>=0;i--) {
      this.scratches[i].life--;
      if (this.scratches[i].life<=0) this.scratches.splice(i,1);
    }
  }

  // ── BOT AI ──
  tickBot(b) {
    if (['dead','escaped'].includes(b.state)) return;
    if (b.state==='carried'||b.state==='hooked') return;
    b.aiTimer++;
    if (b.aiUnhookCD>0) b.aiUnhookCD--;
    if (b.boostTimer>0) b.boostTimer--;
    if (b.enduranceTimer>0) { b.enduranceTimer--; if(b.enduranceTimer===0) b.endurance=false; }

    const k=this.killer;
    const distToKiller = k ? Math.hypot(b.x-k.x, b.y-k.y) : Infinity;

    if (b.state==='downed') {
      if (k) { const dx=b.x-k.x,dy=b.y-k.y,len=Math.hypot(dx,dy)||1; moveEntity(this.map,b,(dx/len)*0.9,(dy/len)*0.9,SURV_R,this.palletMap); }
      return;
    }

    // Mode selection
    if (distToKiller < FLEE_RANGE) {
      // Check if there's a good pallet to loop around
      const loopPallet = this.findLoopPallet(b, k);
      if (loopPallet && b.aiMode!=='loop') {
        b.aiMode='loop'; b.aiLoopPallet=loopPallet; b.aiLoopPhase=0; b.aiLoopTimer=0;
      } else if (!loopPallet) {
        b.aiMode='flee';
      }
    } else if (this.gensRepaired>=5) {
      b.aiMode='exit'; b.aiLoopPallet=null;
    } else {
      const hookedSurv = this.allSurvivors.find(s=>s.state==='hooked'&&s!==b);
      if (hookedSurv && b.aiUnhookCD===0) {
        b.aiMode='rescue'; b.aiRescueTarget=hookedSurv; b.aiLoopPallet=null;
      } else if (b.aiMode==='rescue' && (!hookedSurv||b.aiUnhookCD>0)) {
        b.aiMode='repair';
      } else if (!['rescue','repair'].includes(b.aiMode)) {
        b.aiMode='repair';
      }
    }

    // LOOP mode — run loops around a pallet, drop when killer is close
    if (b.aiMode==='loop') {
      const lp=b.aiLoopPallet;
      if (!lp||!lp.standing) { b.aiMode='flee'; return; }
      b.aiLoopTimer++;
      const px=lp.c*TILE+TILE/2, py=lp.r*TILE+TILE/2;
      const distKP = k ? Math.hypot(k.x-px, k.y-py) : Infinity;

      // Drop pallet when killer is within 2 tiles of the pallet
      if (distKP < TILE*2.5 && lp.standing) {
        this.tryDropPallet(b.x, b.y);
        b.aiMode='flee'; b.aiLoopPallet=null;
        return;
      }

      // Loop around the pallet in a circle
      const loopR = TILE*1.8;
      const angle = (b.aiLoopTimer * 0.04) + Math.PI; // start on far side
      const tx = px + Math.cos(angle)*loopR;
      const ty = py + Math.sin(angle)*loopR;
      const d = Math.hypot(b.x-tx, b.y-ty);
      if (d>8) {
        const dx=(tx-b.x)/d, dy=(ty-b.y)/d;
        let spd = b.state==='injured'?BOT_SPEED*0.75:BOT_FLEE_SPD;
        if(b.boostTimer>0) spd=SURV_BOOST_SPD;
        moveEntity(this.map,b,dx*spd,dy*spd,SURV_R,this.palletMap);
        this.tryLeaveScratches(b,dx,dy);
      }
      // Timeout — give up looping after 5 seconds
      if (b.aiLoopTimer > 300) { b.aiMode='flee'; b.aiLoopPallet=null; }
      return;
    }

    // FLEE
    if (b.aiMode==='flee') {
      if (k) {
        let dx=b.x-k.x, dy=b.y-k.y;
        const len=Math.hypot(dx,dy)||1; dx/=len; dy/=len;
        if (b.aiTimer%30===0) { b.aiWx=dx+(.5-Math.random())*.4; b.aiWy=dy+(.5-Math.random())*.4; }
        const fdx=b.aiWx||dx, fdy=b.aiWy||dy;
        let spd=b.state==='injured'?BOT_SPEED*0.75:BOT_FLEE_SPD;
        if(b.boostTimer>0) spd=SURV_BOOST_SPD;
        moveEntity(this.map,b,fdx*spd,fdy*spd,SURV_R,this.palletMap);
        this.tryLeaveScratches(b,fdx,fdy);
      }
      return;
    }

    // RESCUE
    if (b.aiMode==='rescue') {
      const target=b.aiRescueTarget;
      if (!target||target.state!=='hooked') { b.aiMode='repair'; return; }
      const tx=target.x, ty=target.y;
      const d=Math.hypot(b.x-tx, b.y-ty);
      if (d>INTERACT_R-4) {
        const dx=(tx-b.x)/d, dy=(ty-b.y)/d;
        moveEntity(this.map,b,dx*BOT_SPEED,dy*BOT_SPEED,SURV_R,this.palletMap);
        this.tryLeaveScratches(b,dx,dy);
      } else {
        for (const h of this.hooks) {
          if (h.occ===target) { this.doUnhook(h,b); b.aiUnhookCD=300; b.aiMode='repair'; break; }
        }
      }
      return;
    }

    // REPAIR / EXIT
    if (b.aiTimer%55===0||!b.aiTarget) b.aiTarget=this.pickBotTarget(b);
    if (!b.aiTarget) return;
    const tx=b.aiTarget.c*TILE+TILE/2, ty=b.aiTarget.r*TILE+TILE/2;
    const d=Math.hypot(b.x-tx, b.y-ty);
    if (d>26) {
      let dx=(tx-b.x)/d, dy=(ty-b.y)/d;
      if (b.aiTimer%60===0) {
        const moved=Math.hypot(b.x-b.aiLx,b.y-b.aiLy);
        if(moved<6){b.aiStuck++;const a=Math.random()*Math.PI*2;b.aiWx=Math.cos(a);b.aiWy=Math.sin(a);}
        else b.aiStuck=Math.max(0,b.aiStuck-1);
        b.aiLx=b.x;b.aiLy=b.y;
      }
      if(b.aiStuck>0){dx=b.aiWx;dy=b.aiWy;}
      let spd=BOT_SPEED; if(b.boostTimer>0) spd=SURV_BOOST_SPD;
      moveEntity(this.map,b,dx*spd,dy*spd,SURV_R,this.palletMap);
      this.tryLeaveScratches(b,dx,dy);
    } else {
      if (b.aiTarget.isExit) {
        const e=b.aiTarget.ref;
        if(!e.done){e.prog++;if(e.prog>=EXIT_TICKS){e.done=true;b.state='escaped';}}
      } else {
        const g=b.aiTarget.ref;
        if(!g.done){g.prog++;if(g.prog>=GEN_TICKS){g.done=true;this.gensRepaired++;b.aiTarget=null;}}
        else b.aiTarget=null;
      }
    }
  }

  // Find the best standing pallet to loop around (between bot and killer)
  findLoopPallet(b, k) {
    if (!k) return null;
    let best=null, bestScore=-1;
    for (const p of this.pallets) {
      if (!p.standing) continue;
      const px=p.c*TILE+TILE/2, py=p.r*TILE+TILE/2;
      const distBP = Math.hypot(b.x-px, b.y-py);
      const distKP = Math.hypot(k.x-px, k.y-py);
      // Good loop pallet: close to bot, killer approaching it
      if (distBP > TILE*4) continue;  // too far
      if (distKP < TILE*1.5) continue; // killer already at it
      // Prefer pallets between bot and killer
      const score = (1/distBP) * distKP;
      if (score > bestScore) { bestScore=score; best=p; }
    }
    return best;
  }

  pickBotTarget(b) {
    if (this.gensRepaired>=5) {
      for (const e of this.exits) if(!e.done) return{c:e.c,r:e.r,isExit:true,ref:e};
      return null;
    }
    let best=null,bestD=Infinity;
    for (const g of this.gens) {
      if(g.done) continue;
      const onIt=this.bots.filter(bb=>bb!==b&&bb.aiTarget?.ref===g).length;
      if(onIt>=2) continue;
      const d=Math.hypot(b.x-(g.c*TILE+TILE/2),b.y-(g.r*TILE+TILE/2));
      if(d<bestD){bestD=d;best={c:g.c,r:g.r,isExit:false,ref:g};}
    }
    return best;
  }

  tickHooks() {
    for (const h of this.hooks) {
      if (!h.occ) continue;
      const s=h.occ;
      s.hookTimer--;
      if (s.hookTimer<=0) {
        if (s.hookStage>=3) {
          h.occ=null; s.state='dead'; s.hp=0;
        } else {
          s.hookStage++; s.hookTimer=HOOK_STAGE_TICKS;
        }
      }
    }
  }

  checkWin() {
    if (this.phase!=='playing') return;
    const rs = this.realSurvivors||[];
    // Survivors win if ANY real survivor escapes
    if (rs.some(s=>s.state==='escaped')) {
      this.phase='surv_win'; this.stop(); io.to(this.id).emit('over',{w:'survivors'}); return;
    }
    // Killer wins if ALL real survivors are dead
    if (rs.length>0 && rs.every(s=>s.state==='dead')) {
      this.phase='kill_win'; this.stop(); io.to(this.id).emit('over',{w:'killer'}); return;
    }
  }

  getState() {
    const k=this.killer;
    return {
      t:  this.tick,
      gr: this.gensRepaired,
      k:  k ? {x:k.x,y:k.y,hcd:k.hitCD,st:k.stunned,stype:k.stunType,vcd:k.vaultCD,car:k.carrying?.id||null,ct:k.carryTimer} : null,
      s:  this.allSurvivors.map(s=>({
            id:s.id, bot:s.isBot, bi:s.botIdx, x:s.x, y:s.y, hp:s.hp,
            st:s.state, ht:s.hookTimer, hc:s.hookCount, hs:s.hookStage,
            wg:s.wiggle, wgmax:WIGGLE_THRESH, boost:s.boostTimer>0, end:s.endurance
          })),
      g:  this.gens.map(g=>({r:g.r,c:g.c,p:g.prog,d:g.done,rep:g.repairing})),
      h:  this.hooks.map(h=>({r:h.r,c:h.c,occ:!!h.occ})),
      e:  this.exits.map(e=>({r:e.r,c:e.c,p:e.prog,d:e.done})),
      p:  this.pallets.map(p=>({r:p.r,c:p.c,st:p.standing,type:p.type})),
      sc: this.scratches.map(s=>({x:s.x,y:s.y,a:s.angle,l:s.life,m:s.maxLife})),
    };
  }
}

// ─── MATCHMAKER ───────────────────────────────────────────────────────────────
class MM {
  constructor(onMatch) { this.q=[]; this.timer=null; this.cd=0; this.onMatch=onMatch; }
  join(id,name) {
    if(this.q.find(p=>p.id===id)) return;
    this.q.push({id,name}); this.broadcast();
    if(this.q.length>=5) this.go();
    else if(this.q.length>=2&&!this.timer) this.startCD();
  }
  leave(id) {
    this.q=this.q.filter(p=>p.id!==id);
    if(this.q.length<2&&this.timer){clearInterval(this.timer);this.timer=null;this.cd=0;}
    this.broadcast();
  }
  startCD() {
    this.cd=10;
    this.timer=setInterval(()=>{this.cd--;this.broadcast();if(this.cd<=0){clearInterval(this.timer);this.timer=null;this.go();}},1000);
  }
  go() {
    if(this.timer){clearInterval(this.timer);this.timer=null;}
    if(this.q.length<2) return;
    const players=[...this.q]; this.q=[]; this.cd=0;
    // Truly random killer — shuffle array first to remove any ordering bias
    for(let i=players.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[players[i],players[j]]=[players[j],players[i]];}
    const killer=players[0];
    const survivorIds=players.slice(1).map(p=>p.id);
    this.onMatch(killer.id, survivorIds);
  }
  broadcast() { io.emit('lobby',{players:this.q.map(p=>p.name),cd:this.cd,waiting:this.q.length<2}); }
}

const rooms=new Map();
// kid = killer socket id, sids = array of survivor socket ids
function createRoom(kid, sids) {
  const rid=`r${Date.now()}`;
  const room=new Room(rid);
  room.init(kid, sids);
  rooms.set(rid,room);
  // Join killer
  const ks=io.sockets.sockets.get(kid);
  if(ks){ks.join(rid);ks.emit('role',{role:'killer',rid});}
  // Join ALL survivors
  for(const sid of sids){
    const ss=io.sockets.sockets.get(sid);
    if(ss){ss.join(rid);ss.emit('role',{role:'survivor',rid});}
  }
  io.to(rid).emit('init',{rid,C:{TILE,COLS,ROWS,T,MAP:Array.from(MAP)},state:room.getState()});
  room.start();
}
const mm=new MM(createRoom);

io.on('connection',sock=>{
  sock.on('join',  ({name})=>mm.join(sock.id,(name||'Player').slice(0,16)));
  sock.on('leave', ()=>mm.leave(sock.id));
  sock.on('I',     ({rid,i})=>{const r=rooms.get(rid);if(r)r.applyInput(sock.id,i);});
  sock.on('disconnect',()=>{
    mm.leave(sock.id);
    for(const [id,room] of rooms){
      const isKiller=room.killer?.id===sock.id;
      const isSurv=(room.realSurvivors||[]).some(s=>s.id===sock.id);
      if(isKiller||isSurv){
        io.to(id).emit('dc',{});room.stop();rooms.delete(id);
      }
    }
  });
});

const PORT=process.env.PORT||3000;
server.listen(PORT,()=>console.log(`DBD2D v6 on :${PORT}`));
