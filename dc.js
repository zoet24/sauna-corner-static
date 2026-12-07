/* Minimal runtime for the Sauna prototype's .dc.html screens.
   Supports: {{ holes }}, <sc-if>, <sc-for>, <dc-import>, onClick/onChange,
   DCLogic (props / state / setState / renderVals), links between screens. */
(function () {
  'use strict';

  var SCREENS = ['Main', 'Sauna', 'Profile', 'Settings'];
  var START = 'Main';
  var DIR = 'screens/';

  /* ---------- logic base class ---------- */
  function DCLogic(props) {
    this.props = props || {};
    this.state = {};
    this.__screen = null;
  }
  DCLogic.prototype.setState = function (p, cb) {
    var patch = typeof p === 'function' ? p(this.state, this.props) : p;
    this.state = Object.assign({}, this.state, patch);
    if (this.__screen) this.__screen.schedule();
    if (cb) cb();
  };
  DCLogic.prototype.forceUpdate = function () {
    if (this.__screen) this.__screen.schedule();
  };
  // allow `class Component extends DCLogic` with a constructor calling super(p)
  DCLogic = (function (Base) {
    return class DCLogic {
      constructor(props) { this.props = props || {}; this.state = {}; this.__screen = null; }
      setState(p, cb) { Base.prototype.setState.call(this, p, cb); }
      forceUpdate() { Base.prototype.forceUpdate.call(this); }
    };
  })(DCLogic);

  /* ---------- loading component definitions ---------- */
  var defs = {};
  var loading = {};
  var seenStyles = new Set();

  function parseDef(src) {
    // <select> would swallow unknown tags like <sc-for>; use a stand-in tag
    src = src.replace(/<select\b/gi, '<x-select').replace(/<\/select>/gi, '</x-select>');
    var doc = new DOMParser().parseFromString(src, 'text/html');
    var root = doc.querySelector('x-dc');
    var helmet = root.querySelector('helmet');
    var styles = [];
    if (helmet) {
      helmet.querySelectorAll('style').forEach(function (s) { styles.push(s.textContent); });
      helmet.remove();
    }
    var script = doc.querySelector('script[data-dc-script]');
    var Cls = new Function('DCLogic', script.textContent + '\n;return Component;')(DCLogic);
    return { root: root, styles: styles, Cls: Cls };
  }

  function loadDeep(name) {
    if (defs[name]) return Promise.resolve(defs[name]);
    if (loading[name]) return loading[name];
    loading[name] = fetch(DIR + name + '.dc.html')
      .then(function (r) {
        if (!r.ok) throw new Error('Could not load ' + name);
        return r.text();
      })
      .then(function (src) {
        var def = parseDef(src);
        defs[name] = def;
        def.styles.forEach(function (css) {
          if (seenStyles.has(css)) return;
          seenStyles.add(css);
          var el = document.createElement('style');
          el.textContent = css;
          document.head.insertBefore(el, document.getElementById('overrides'));
        });
        var deps = [];
        def.root.querySelectorAll('dc-import').forEach(function (n) { deps.push(loadDeep(n.getAttribute('name'))); });
        return Promise.all(deps).then(function () { return def; });
      });
    return loading[name];
  }

  /* ---------- template evaluation ---------- */
  var WHOLE = /^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/;
  var HOLE = /\{\{\s*([^}]+?)\s*\}\}/g;
  var BOOL = { disabled: 1, readonly: 1, checked: 1, selected: 1, hidden: 1, required: 1 };

  function resolve(scope, p) {
    p = p.trim();
    if (p === 'true') return true;
    if (p === 'false') return false;
    if (p === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(p)) return Number(p);
    var parts = p.split('.');
    var v = scope[parts[0]];
    for (var i = 1; i < parts.length && v != null; i++) v = v[parts[i]];
    return v;
  }
  function interp(s, scope) {
    return s.replace(HOLE, function (_, p) {
      var v = resolve(scope, p);
      return v == null || v === false ? '' : String(v);
    });
  }
  function attrVal(n, name, scope) {
    var raw = n.getAttribute(name);
    if (raw == null) return undefined;
    var m = WHOLE.exec(raw);
    if (m) return resolve(scope, m[1]);
    return raw.indexOf('{{') >= 0 ? interp(raw, scope) : raw;
  }
  function camel(s) { return s.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); }); }

  function bindEvent(el, attrName, fn) {
    var type = attrName.slice(2).toLowerCase();
    var tag = el.localName;
    if (type === 'change' && (tag === 'input' || tag === 'textarea')) type = 'input';
    el.__h = el.__h || {};
    el.__h['on' + type] = fn;
    el['on' + type] = fn;
  }

  function renderKids(tpl, ctx, scope, key, out) {
    var i = 0;
    tpl.childNodes.forEach(function (n) { renderNode(n, ctx, scope, key + '.' + (i++), out); });
  }

  function renderNode(n, ctx, scope, key, out) {
    if (n.nodeType === 3) { out.appendChild(document.createTextNode(interp(n.data, scope))); return; }
    if (n.nodeType !== 1) return;
    var tag = n.localName;
    if (tag === 'helmet') return;

    if (tag === 'sc-if') {
      if (attrVal(n, 'value', scope)) renderKids(n, ctx, scope, key, out);
      return;
    }
    if (tag === 'sc-for') {
      var list = attrVal(n, 'list', scope) || [];
      var as = n.getAttribute('as') || 'item';
      list.forEach(function (item, idx) {
        var s = Object.create(scope);
        s[as] = item;
        s.$index = idx;
        renderKids(n, ctx, s, key + ':' + idx, out);
      });
      return;
    }
    if (tag === 'dc-import') {
      var name = n.getAttribute('name');
      var def = defs[name];
      var props = {};
      for (var k = 0; k < n.attributes.length; k++) {
        var a = n.attributes[k];
        if (a.name === 'name' || a.name.indexOf('hint-') === 0) continue;
        props[camel(a.name)] = attrVal(n, a.name, scope);
      }
      var inst = ctx.screen.instance(key, def, props);
      var vals = inst.renderVals ? inst.renderVals() : {};
      renderKids(def.root, ctx, Object.assign(Object.create(null), vals), key, out);
      return;
    }

    var realTag = tag === 'x-select' ? 'select' : tag;
    var el = document.createElementNS(n.namespaceURI, realTag);
    for (var j = 0; j < n.attributes.length; j++) {
      var at = n.attributes[j];
      var nm = at.name;
      if (nm.indexOf('hint-') === 0) continue;
      var m = WHOLE.exec(at.value);
      var hasHole = at.value.indexOf('{{') >= 0;
      var raw = m ? resolve(scope, m[1]) : (hasHole ? interp(at.value, scope) : at.value);
      if (nm.length > 2 && nm.indexOf('on') === 0) {
        if (typeof raw === 'function') bindEvent(el, nm, raw);
        continue;
      }
      if (nm === 'value' && hasHole && (tag === 'input' || tag === 'x-select' || tag === 'textarea')) {
        el.__value = raw == null ? '' : String(raw);
        continue;
      }
      if (BOOL[nm]) {
        if (!hasHole || (raw && raw !== 'false')) el.setAttribute(nm, '');
        continue;
      }
      if (raw === false || raw == null) continue;
      el.setAttribute(nm, String(raw));
    }
    renderKids(n, ctx, scope, key, el);
    if (el.__value !== undefined) el.value = el.__value;
    out.appendChild(el);
  }

  /* ---------- patching the live DOM ---------- */
  function patchAttrs(d, s) {
    var i, a;
    for (i = d.attributes.length - 1; i >= 0; i--) {
      a = d.attributes[i];
      if (!s.hasAttribute(a.name)) d.removeAttribute(a.name);
    }
    for (i = 0; i < s.attributes.length; i++) {
      a = s.attributes[i];
      if (d.getAttribute(a.name) !== a.value) d.setAttribute(a.name, a.value);
    }
    var old = d.__h || {};
    for (var k in old) d[k] = null;
    d.__h = s.__h;
    if (s.__h) for (var h in s.__h) d[h] = s.__h[h];
    d.__value = s.__value;
  }
  function patchChildren(dst, src) {
    var dk = Array.prototype.slice.call(dst.childNodes);
    var sk = Array.prototype.slice.call(src.childNodes);
    var n = Math.max(dk.length, sk.length);
    for (var i = 0; i < n; i++) {
      var d = dk[i], s = sk[i];
      if (!s) { dst.removeChild(d); continue; }
      if (!d) { dst.appendChild(s); continue; }
      if (d.nodeType !== s.nodeType || (d.nodeType === 1 && (d.localName !== s.localName || d.namespaceURI !== s.namespaceURI))) {
        dst.replaceChild(s, d);
        continue;
      }
      if (d.nodeType === 3) { if (d.data !== s.data) d.data = s.data; continue; }
      patchAttrs(d, s);
      patchChildren(d, s);
      if (s.__value !== undefined && d.value !== s.__value) d.value = s.__value;
    }
  }

  /* ---------- a screen (root component + its children's state) ---------- */
  function Screen(name, el) {
    this.name = name;
    this.el = el;
    this.insts = new Map();
    this.used = null;
    this.pending = false;
  }
  Screen.prototype.instance = function (key, def, props) {
    var rec = this.insts.get(key);
    if (!rec || rec.def !== def) {
      var inst = new def.Cls(props);
      inst.__screen = this;
      rec = { def: def, inst: inst };
      this.insts.set(key, rec);
      if (inst.componentDidMount) setTimeout(function () { inst.componentDidMount(); }, 0);
    } else {
      rec.inst.props = props;
    }
    this.used.add(key);
    return rec.inst;
  };
  Screen.prototype.schedule = function () {
    var self = this;
    if (this.pending) return;
    this.pending = true;
    Promise.resolve().then(function () { self.pending = false; self.render(); });
  };
  Screen.prototype.render = function () {
    var def = defs[this.name];
    this.used = new Set();
    var tmp = document.createElement('div');
    var node = document.createElement('dc-import');
    node.setAttribute('name', this.name);
    renderNode(node, { screen: this }, Object.create(null), 'r', tmp);
    var self = this;
    this.insts.forEach(function (_, k) {
      if (!self.used.has(k)) {
        var rec = self.insts.get(k);
        if (rec.inst.componentWillUnmount) rec.inst.componentWillUnmount();
        self.insts.delete(k);
      }
    });
    patchChildren(this.el, tmp);
  };

  /* ---------- router ---------- */
  var screens = {};
  var app;

  function show(name) {
    SCREENS.forEach(function (s) { if (screens[s]) screens[s].el.hidden = s !== name; });
    var sc = screens[name];
    var ph = sc.el.querySelector('.phone');
    if (ph) ph.scrollTop = 0;
    window.scrollTo(0, 0);
  }
  function go(name, push) {
    if (SCREENS.indexOf(name) < 0) name = START;
    return loadDeep(name).then(function () {
      if (!screens[name]) {
        var el = document.createElement('div');
        el.className = 'screen';
        el.hidden = true;
        app.appendChild(el);
        screens[name] = new Screen(name, el);
        screens[name].render();
      }
      show(name);
      if (push) history.pushState({ s: name }, '', '#/' + name);
      document.title = 'Sauna prototype';
    });
  }
  function fromHash() {
    var m = /^#\/?([A-Za-z]+)/.exec(location.hash);
    return m && SCREENS.indexOf(m[1]) >= 0 ? m[1] : START;
  }

  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var h = a.getAttribute('href');
    var m = /^([A-Za-z]+)\.dc\.html$/.exec(h);
    if (m) { e.preventDefault(); go(m[1], true); return; }
    if (/^https?:/i.test(h)) { e.preventDefault(); window.open(h, '_blank', 'noopener'); return; }
    if (h.charAt(0) === '#') e.preventDefault();
  });
  window.addEventListener('popstate', function () { go(fromHash(), false); });

  document.addEventListener('DOMContentLoaded', function () {
    app = document.getElementById('app');
    var first = fromHash();
    go(first, false).then(function () {
      history.replaceState({ s: first }, '', '#/' + first);
      // warm the other screens so the first tap is instant
      SCREENS.forEach(function (s) { if (s !== first) loadDeep(s); });
    }).catch(function (err) {
      app.textContent = 'Could not start the prototype: ' + err.message + ' (open it from a web server, not a file).';
    });
  });
})();
