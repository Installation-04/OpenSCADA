// Connection page of the OpenSCADA client: saved servers, reachability check, then navigation
// to the chosen server. Nothing here talks to a PLC; all process logic is on the server.
(() => {
  'use strict';
  const KEY = 'openscada.servers.v1';
  const fr = (navigator.language || '').toLowerCase().startsWith('fr');
  const T = fr
    ? {
        lead: 'Choisissez un serveur.',
        title: 'Ajouter un serveur',
        name: 'Nom',
        url: 'Adresse',
        save: 'Enregistrer',
        connect: 'Connexion',
        remove: 'Retirer',
        checking: 'Vérification de ',
        unreachable: 'Serveur injoignable : ',
        badUrl: "L'adresse doit commencer par http:// ou https://",
        hint: 'Une adresse http:// transmet les mots de passe en clair : à réserver à un réseau de confiance (HTTPS recommandé). Ctrl+L revient à cette page.',
        none: 'Aucun serveur enregistré.',
      }
    : {
        lead: 'Choose a server.',
        title: 'Add a server',
        name: 'Name',
        url: 'Address',
        save: 'Save',
        connect: 'Connect',
        remove: 'Remove',
        checking: 'Checking ',
        unreachable: 'Server unreachable: ',
        badUrl: 'The address must start with http:// or https://',
        hint: 'An http:// address sends passwords in clear text: only on a trusted network (HTTPS recommended). Ctrl+L returns to this page.',
        none: 'No saved server.',
      };
  document.documentElement.lang = fr ? 'fr' : 'en';
  const $ = (id) => document.getElementById(id);
  $('lead').textContent = T.lead;
  $('add-title').textContent = T.title;
  $('l-name').textContent = T.name;
  $('l-url').textContent = T.url;
  $('add-btn').textContent = T.save;
  $('hint').textContent = T.hint;

  const load = () => {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };
  const store = (v) => localStorage.setItem(KEY, JSON.stringify(v));
  const status = (msg, error = false) => {
    const s = $('status');
    s.textContent = msg;
    s.className = error ? 'error' : '';
  };

  function normalize(raw) {
    let u;
    try {
      u = new URL(raw.trim());
    } catch {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    u.username = '';
    u.password = '';
    return u.toString();
  }

  async function connect(url) {
    status(T.checking + url + '…');
    try {
      // no-cors: only reachability is needed (the server does not send CORS headers to this origin).
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 6000);
      await fetch(new URL('healthz', url), {
        mode: 'no-cors',
        cache: 'no-store',
        signal: ctl.signal,
      });
      clearTimeout(timer);
    } catch (e) {
      status(T.unreachable + url, true);
      return;
    }
    window.location.href = url;
  }

  function render() {
    const ul = $('servers');
    ul.textContent = '';
    const list = load();
    if (!list.length) {
      const li = document.createElement('li');
      li.textContent = T.none;
      ul.appendChild(li);
      return;
    }
    list.forEach((s, i) => {
      const li = document.createElement('li');
      const info = document.createElement('div');
      info.className = 'info';
      const b = document.createElement('b');
      b.textContent = s.name;
      const sm = document.createElement('small');
      sm.textContent = s.url;
      info.append(b, sm);
      const go = document.createElement('button');
      go.textContent = T.connect;
      go.onclick = () => connect(s.url);
      const rm = document.createElement('button');
      rm.textContent = T.remove;
      rm.className = 'secondary';
      rm.onclick = () => {
        const l = load();
        l.splice(i, 1);
        store(l);
        render();
      };
      li.append(info, go, rm);
      ul.appendChild(li);
    });
  }

  $('add').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const url = normalize($('url').value);
    if (!url) {
      status(T.badUrl, true);
      return;
    }
    const l = load();
    l.push({ name: $('name').value.trim().slice(0, 60), url });
    store(l);
    $('name').value = '';
    $('url').value = '';
    status('');
    render();
  });
  render();
})();
