/* Sincronização Jeff House <-> Firebase.
   O app continua salvando no aparelho (localStorage). Este arquivo junta as mudanças
   do aparelho com as da nuvem comparando as duas com a última versão sincronizada. */
(function () {
  const LOCAIS = ['currentWeek', 'selectedAreaFilter']; // preferências de tela: não sincronizam
  const copia = v => JSON.parse(JSON.stringify(v));
  const canon = v => JSON.stringify(v, (k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map(c => [c, x[c]])) : x);
  const igual = (a, b) => canon(a) === canon(b);
  const ehObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const temIds = a => a.every(i => ehObj(i) && i.id !== undefined);

  // Junta três versões: base (última sincronizada), l (aparelho), r (nuvem)
  function juntar(b, l, r, primeira, caminho) {
    if (igual(l, r)) return l;
    if (igual(l, b)) return r;
    if (igual(r, b)) return l;

    if ((Array.isArray(l) || l === undefined) && (Array.isArray(r) || r === undefined)) {
      const B = Array.isArray(b) ? b : [], L = l || [], R = r || [];
      if (temIds(B) && temIds(L) && temIds(R)) {
        const mapa = a => new Map(a.map(i => [i.id, i]));
        const mb = mapa(B), ml = mapa(L), mr = mapa(R);
        const saida = [];
        new Set([...mr.keys(), ...ml.keys()]).forEach(id => {
          const x = mb.get(id), y = ml.get(id), z = mr.get(id);
          if (y && z) saida.push(juntar(x, y, z, primeira, caminho));
          else if (!x || !igual(x, y || z)) saida.push(y || z); // novo, ou editado depois de apagado
        });
        return saida;
      }
      // listas simples (datas de check-in, dias concluídos)
      const todos = [...new Set([...R, ...L])];
      return todos.filter(v => (L.includes(v) && R.includes(v)) || !B.includes(v));
    }

    if ((ehObj(l) || l === undefined) && (ehObj(r) || r === undefined)) {
      const B = ehObj(b) ? b : {}, L = l || {}, R = r || {}, saida = {};
      new Set([...Object.keys(R), ...Object.keys(L)]).forEach(k => {
        const v = juntar(B[k], L[k], R[k], primeira, caminho + '.' + k);
        if (v !== undefined) saida[k] = v;
      });
      return saida;
    }

    // contadores diários (questões, flashcards, foco): soma o que cada aparelho acrescentou
    if (caminho.startsWith('.dailyLog.') && typeof l === 'number' && typeof r === 'number') {
      return primeira ? Math.max(l, r) : Math.max(0, l + r - (b || 0));
    }
    if (caminho === '.bestStreak' || caminho === '.lastDay' || caminho === '.lastCheckIn') return l > r ? l : r;
    // os dois mudaram o mesmo campo: na 1ª conexão vale a nuvem, depois vale este aparelho
    return primeira ? r : l;
  }

  function preparar(s) {
    const c = copia(s);
    LOCAIS.forEach(k => delete c[k]);
    // virada do dia (mesma regra do app), para um aparelho atrasado não desmarcar o de hoje
    const hoje = getTodayISO();
    if (c.lastDay && c.lastDay < hoje) {
      [...(c.goals || []), ...(c.agenda || [])].forEach(i => { i.done = false; });
      c.lastDay = hoje;
    }
    return c;
  }
  function estadoZerado() {
    const s = copia(DEFAULT_STATE);
    aplicarCrono(s);
    return preparar(s);
  }

  /* ---------- Interface ---------- */
  let auth, db, user, parar, timer, rodando = false, denovo = false, pendenteRender = false;
  const $ = id => document.getElementById(id);
  const status = (txt, cor) => {
    $('sync-status').textContent = txt;
    $('sync-dot').style.background = cor || '#94a3b8';
  };
  const digitando = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')
    && !['checkbox', 'radio', 'file'].includes(document.activeElement.type);

  function redesenhar() {
    if (digitando()) { pendenteRender = true; return; }
    pendenteRender = false;
    renderAll();
    lucide.createIcons();
  }
  document.addEventListener('focusout', () => setTimeout(() => { if (pendenteRender) redesenhar(); }, 100));

  function aplicar(novo) {
    state = { ...copia(novo), currentWeek: state.currentWeek, selectedAreaFilter: state.selectedAreaFilter };
    aplicarCrono(state);
    ajustarAreas();
    syncStreak();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    redesenhar();
  }

  /* ---------- Sincronização ---------- */
  async function sincronizar() {
    if (!user) return;
    if (rodando) { denovo = true; return; }
    if (!navigator.onLine) { status('Offline: salvo no aparelho', '#f59e0b'); return; }
    rodando = true;
    const uid = user.uid;
    const chaveBase = 'jeff_house_base_' + uid;
    try {
      status('Sincronizando…', '#38bdf8');
      const guardada = localStorage.getItem(chaveBase);
      const primeira = !guardada;
      const base = guardada ? preparar(JSON.parse(guardada)) : estadoZerado();
      const antes = preparar(state);
      const ref = db.doc(`users/${uid}/dados/estado`);

      const final = await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const gravar = dados => tx.set(ref, {
          json: JSON.stringify(dados),
          atualizado: firebase.firestore.FieldValue.serverTimestamp()
        });
        if (!snap.exists) { gravar(antes); return antes; }
        const cru = JSON.parse(snap.data().json);
        const junto = juntar(base, antes, preparar(cru), primeira, '');
        if (!igual(junto, cru)) gravar(junto);
        return junto;
      });
      if (!user || user.uid !== uid) return;

      // mantém o que foi mexido enquanto a sincronização acontecia
      const agora = preparar(state);
      const novo = juntar(antes, agora, final, false, '');
      localStorage.setItem(chaveBase, JSON.stringify(final));
      if (!igual(novo, agora)) aplicar(novo);
      if (!igual(novo, final)) denovo = true;
      status('Sincronizado', '#10b981');
      return true;
    } catch (e) {
      console.error(e);
      status(e.code === 'permission-denied' ? 'Sem permissão: confira as regras' : 'Falhou: toque para ver', '#f43f5e');
      $('sync-erro').textContent = e.message;
    } finally {
      rodando = false;
      if (denovo) { denovo = false; agendar(); }
    }
  }
  function agendar() { clearTimeout(timer); timer = setTimeout(sincronizar, 1200); }

  // toda vez que o app salva, agenda o envio
  const salvarOriginal = saveState;
  saveState = function () { salvarOriginal(); if (user) agendar(); };

  /* ---------- Login ---------- */
  // passo: 'form' (login), 'crono' (primeiro envio do cronograma) ou nada (só a mensagem)
  function porta(msg, passo) {
    $('porta').style.display = 'flex';
    $('porta-msg').textContent = msg;
    $('porta-form').style.display = passo === 'form' ? 'flex' : 'none';
    $('porta-crono').style.display = passo === 'crono' ? 'block' : 'none';
  }
  const refCrono = () => db.doc(`users/${user.uid}/dados/cronograma`);

  function usarCrono(lista) {
    CRONO = lista;
    localStorage.setItem(CRONO_KEY, JSON.stringify(lista));
  }
  function abrirApp() {
    aplicarCrono(state);
    ajustarAreas();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    renderAll();
    lucide.createIcons();
    $('porta').style.display = 'none';
    if (parar) parar();
    parar = db.doc(`users/${user.uid}/dados/estado`).onSnapshot(
      s => { if (!s.metadata.hasPendingWrites) agendar(); },
      e => { console.error(e); status('Sem permissão: confira as regras', '#f43f5e'); $('sync-erro').textContent = e.message; });
    sincronizar();
    // pega a lista nova se ela foi trocada em outro aparelho
    refCrono().get().then(d => { if (d.exists) usarCrono(JSON.parse(d.data().json)); }).catch(() => {});
  }
  async function carregar() {
    if (CRONO.length) return abrirApp();
    porta('Buscando seus dados…');
    try {
      const snap = await refCrono().get();
      if (!snap.exists) return porta('Primeiro acesso: envie o arquivo do seu cronograma (só desta vez).', 'crono');
      usarCrono(JSON.parse(snap.data().json));
      abrirApp();
    } catch (e) {
      console.error(e);
      porta('Não consegui buscar os dados (' + (e.code || e.message) + '). Confira a internet e as regras, depois recarregue.');
    }
  }
  window.enviarCrono = async e => {
    const arquivo = e.target.files[0];
    e.target.value = '';
    if (!arquivo) return;
    try {
      const lista = JSON.parse(await arquivo.text());
      if (!Array.isArray(lista) || !lista.length || !lista.every(i => Array.isArray(i) && i.length === 4)) throw new Error('arquivo errado');
      porta('Enviando…');
      await refCrono().set({ json: JSON.stringify(lista) });
      usarCrono(lista);
      abrirApp();
    } catch (err) {
      porta('Não deu certo (' + (err.code || err.message) + '). Tente de novo.', 'crono');
    }
  };

  /* ---------- Trocar o cronograma ---------- */
  function validarCrono(lista) {
    if (!Array.isArray(lista) || !lista.length) throw new Error('arquivo errado');
    const areas = new Set([...AREAS.map(a => a.name), 'Clínica Médica', 'GO']);
    lista.forEach((i, n) => {
      const onde = 'item ' + (n + 1) + ': ';
      if (!Array.isArray(i) || i.length !== 4) throw new Error(onde + 'precisa ter semana, área, tipo e título');
      if (!Number.isInteger(i[0]) || i[0] < 1 || i[0] > 47) throw new Error(onde + 'semana deve ser um número de 1 a 47');
      if (!areas.has(i[1])) throw new Error(onde + 'área desconhecida "' + i[1] + '"');
    });
  }
  async function trocarCrono(e) {
    const arquivo = e.target.files[0];
    e.target.value = '';
    if (!arquivo || !user) return;
    try {
      const lista = JSON.parse(await arquivo.text());
      validarCrono(lista);
      if (!confirm('Trocar o cronograma por este, com ' + lista.length + ' assuntos? Os que você criou no app continuam.')) return;
      while (rodando) await new Promise(r => setTimeout(r, 200));
      if ((await sincronizar()) !== true) throw new Error('sincronize antes de trocar');
      await refCrono().set({ json: JSON.stringify(lista) });
      usarCrono(lista);
      // blocos da agenda deixam de apontar para assuntos antigos
      [...(state.agenda || []), ...(state.lifeWeek || [])].forEach(i => {
        if (String(i.topicId || '').startsWith('m_')) i.topicId = null;
      });
      delete state.cronoVer;
      aplicarCrono(state);
      ajustarAreas();
      saveState();
      renderAll();
      lucide.createIcons();
      fecharSync();
      alert('Cronograma atualizado!');
    } catch (err) {
      alert('Não troquei o cronograma: ' + (err.code || err.message));
    }
  }
  function criarBotaoCrono() {
    const caixa = $('sync-logado');
    const rotulo = document.createElement('label');
    rotulo.className = 'block w-full py-2.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-extrabold text-center cursor-pointer';
    rotulo.textContent = 'Atualizar cronograma';
    const campo = document.createElement('input');
    campo.type = 'file';
    campo.accept = '.json';
    campo.className = 'hidden';
    campo.addEventListener('change', trocarCrono);
    rotulo.appendChild(campo);
    caixa.insertBefore(rotulo, caixa.lastElementChild);
  }

  window.abrirSync = () => {
    $('sync-modal').classList.remove('hidden');
    $('sync-email-atual').textContent = user ? user.email : '';
  };
  window.fecharSync = () => $('sync-modal').classList.add('hidden');
  window.sincronizarAgora = () => { fecharSync(); sincronizar(); };
  // sair apaga os dados deste aparelho (eles continuam na nuvem)
  window.sairSync = async () => {
    while (rodando) await new Promise(r => setTimeout(r, 200));
    if ((await sincronizar()) !== true && !confirm('Há mudanças que talvez não foram enviadas. Sair mesmo assim e apagar deste aparelho?')) return;
    clearTimeout(timer);
    if (parar) parar();
    const base = 'jeff_house_base_' + user.uid;
    user = null;
    await auth.signOut();
    [STORAGE_KEY, CRONO_KEY, base].forEach(k => localStorage.removeItem(k));
    location.reload();
  };
  window.entrarSync = async e => {
    e.preventDefault();
    porta('Entrando…', 'form');
    try {
      await auth.signInWithEmailAndPassword($('sync-email').value.trim(), $('sync-senha').value);
      $('sync-senha').value = '';
    } catch (err) {
      porta('Não deu para entrar (' + err.code + ').', 'form');
    }
  };

  window.addEventListener('load', () => {
    criarBotaoCrono();
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
    const cfg = window.FIREBASE_CONFIG;
    if (!window.firebase) return porta('Sem conexão com o Firebase. Confira a internet e recarregue.');
    if (!cfg || cfg.apiKey === 'COLE_AQUI') return porta('Firebase não configurado: preencha o firebase-config.js.');
    firebase.initializeApp(cfg);
    auth = firebase.auth();
    db = firebase.firestore();
    auth.onAuthStateChanged(u => {
      user = u;
      if (parar) { parar(); parar = null; }
      if (!u) return porta('Entre para acessar.', 'form');
      carregar();
    });
  });
  window.addEventListener('online', agendar);
  window.addEventListener('offline', () => { if (user) status('Offline: salvo no aparelho', '#f59e0b'); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) agendar(); });
  // duas abas abertas no mesmo navegador
  window.addEventListener('storage', e => {
    if (e.key === STORAGE_KEY && e.newValue) { state = loadState(); ajustarAreas(); redesenhar(); }
  });
})();
