export const PRETTY_EXPORT_JS = `
    (function() {
      'use strict';

      var THEME_KEY = 'pi-pretty-export:theme';
      var SIDEBAR_KEY = 'pi-pretty-export:sidebar-collapsed';

      var TONE_WORDS = {
        danger: ['costs money', 'destructive', 'irreversible'],
        error: ['failed', 'blocked', 'broken', 'unsafe', 'fail', 'failing', 'error', 'rejected', 'down'],
        warning: [
          'needs you', 'decision', 'unverified', 'partial', 'skipped', 'in progress',
          'pending', 'at risk', 'needs review', 'waiting', 'review', 'todo', 'stale', 'draft'
        ],
        success: [
          'done', 'passed', 'observed', 'fixed', 'live', 'recommended', 'keep', 'pass',
          'ready', 'merged', 'safe', 'verified', 'shipped', 'ok', 'approved',
          'complete', 'completed', 'finished', 'healthy'
        ],
        mode: ['brainstorm', 'investigate', 'preview', 'implement', 'qualify'],
        owner: ['owned', 'shared', 'foreign']
      };
      var TONE_ORDER = ['danger', 'error', 'warning', 'success', 'mode', 'owner'];

      var sessionData = loadSessionData();
      var sessionMeta = buildSessionMeta(sessionData);

      var state = {
        toolsOpen: false,
        thinkingOpen: false,
        sidebarCollapsed: readStorage(SIDEBAR_KEY) === '1',
        theme: readStorage(THEME_KEY) || 'dark'
      };

      applyTheme(state.theme);
      applySidebarCollapsed(state.sidebarCollapsed);

      function readStorage(key) {
        try { return localStorage.getItem(key); } catch (e) { return null; }
      }

      function writeStorage(key, value) {
        try { localStorage.setItem(key, value); } catch (e) {}
      }

      function loadSessionData() {
        try {
          var el = document.getElementById('session-data');
          if (!el || !el.textContent) return null;
          var binary = atob(el.textContent);
          var bytes = new Uint8Array(binary.length);
          for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          return JSON.parse(new TextDecoder('utf-8').decode(bytes));
        } catch (e) {
          return null;
        }
      }

      function buildSessionMeta(data) {
        var meta = {
          name: '',
          cwd: data && data.header && data.header.cwd ? data.header.cwd : '',
          id: data && data.header && data.header.id ? data.header.id : '',
          toolCalls: new Map(),
          toolResultLines: new Map(),
          hasHiddenCustom: false
        };
        if (!data || !Array.isArray(data.entries)) return meta;

        for (var i = 0; i < data.entries.length; i++) {
          var entry = data.entries[i];
          if (!entry) continue;
          if (entry.type === 'session_info' && entry.name) {
            meta.name = String(entry.name);
          } else if (entry.type === 'custom_message' && entry.display === false) {
            meta.hasHiddenCustom = true;
          } else if (entry.type === 'message' && entry.message) {
            var msg = entry.message;
            if (msg.role === 'assistant' && Array.isArray(msg.content)) {
              for (var j = 0; j < msg.content.length; j++) {
                var block = msg.content[j];
                if (block && block.type === 'toolCall') {
                  meta.toolCalls.set(block.id, { name: block.name || 'tool', arguments: block.arguments || {} });
                }
              }
            } else if (msg.role === 'toolResult' && msg.toolCallId && Array.isArray(msg.content)) {
              var text = msg.content
                .filter(function(c) { return c && c.type === 'text' && c.text; })
                .map(function(c) { return c.text; })
                .join('\\n')
                .trim();
              if (text) {
                meta.toolResultLines.set(msg.toolCallId, text.split('\\n').length);
              }
            }
          }
        }
        return meta;
      }

      function shortenPath(p) {
        if (typeof p !== 'string') return '';
        var match = p.match(/^\\/(?:Users|home)\\/[^/]+(\\/.*)?$/);
        if (match) return '~' + (match[1] || '');
        return p;
      }

      function compactLine(text, maxLen) {
        var clean = String(text || '').replace(/\\s+/g, ' ').trim();
        if (!maxLen || clean.length <= maxLen) return clean;
        return clean.slice(0, maxLen - 1) + '…';
      }

      function formatReadRange(args) {
        if (!args || (args.offset == null && args.limit == null)) return '';
        var start = args.offset == null ? 1 : Number(args.offset);
        if (!Number.isFinite(start)) return '';
        if (args.limit == null) return ':' + start;
        var count = Number(args.limit);
        if (!Number.isFinite(count)) return ':' + start;
        return ':' + start + '-' + (start + count - 1);
      }

      function summarizeTool(name, args, fallbackText) {
        args = args || {};
        switch (name) {
          case 'bash': {
            var cmd = String(args.command || fallbackText || '').replace(/^\\$\\s*/, '');
            var firstLine = cmd.split('\\n').map(function(l) { return l.trim(); }).find(Boolean) || cmd;
            return { badge: '$', summary: compactLine(firstLine, 140) };
          }
          case 'read':
            return {
              badge: 'read',
              summary: shortenPath(String(args.path || args.file_path || '')) + formatReadRange(args)
            };
          case 'write': {
            var writeLines = typeof args.content === 'string' ? args.content.split('\\n').length : 0;
            return {
              badge: 'write',
              summary: shortenPath(String(args.path || args.file_path || '')),
              extraMeta: writeLines ? writeLines + 'L' : ''
            };
          }
          case 'edit':
            return { badge: 'edit', summary: shortenPath(String(args.path || args.file_path || '')) };
          case 'grep': {
            var pat = args.pattern ? '/' + args.pattern + '/' : '';
            var where = args.path ? ' in ' + shortenPath(String(args.path)) : '';
            return { badge: 'grep', summary: compactLine(pat + where, 140) };
          }
          case 'find': {
            var fpat = String(args.pattern || '');
            var fwhere = args.path ? ' in ' + shortenPath(String(args.path)) : '';
            return { badge: 'find', summary: compactLine(fpat + fwhere, 140) };
          }
          case 'ls':
            return { badge: 'ls', summary: shortenPath(String(args.path || '.')) };
          case 'subagent_spawn': {
            var model = typeof args.model === 'string' ? args.model.split('/').pop() : '';
            var label = args.name ? String(args.name) : compactLine(args.prompt || '', 90);
            return { badge: 'spawn', summary: label, extraMeta: model };
          }
          case 'subagent_message':
            return {
              badge: 'msg',
              summary: (args.id ? args.id + ' · ' : '') + compactLine(args.message || '', 120)
            };
          case 'subagent_wait':
          case 'subagent_remove':
          case 'subagent_compact':
          case 'subagent_cancel': {
            var shortName = name.replace('subagent_', '');
            var ids = Array.isArray(args.ids) ? args.ids.join(', ') : '';
            return { badge: shortName, summary: ids || compactLine(JSON.stringify(args), 80) };
          }
          case 'subagent_list':
            return { badge: 'subagents', summary: 'list' };
          case 'background_tasks': {
            var taskIds = Array.isArray(args.ids) ? args.ids.join(', ') : '';
            return { badge: 'tasks', summary: [args.action, taskIds].filter(Boolean).join(' ') };
          }
          case 'slack_search':
            return { badge: 'slack', summary: 'search ' + compactLine(args.query || '', 120) };
          case 'slack_read':
            if (args.file_id) return { badge: 'slack', summary: 'file ' + String(args.file_id) };
            return { badge: 'slack', summary: (args.message_ts ? 'thread ' : 'read ') + String(args.channel || '') };
          case 'slack_create_draft':
            return { badge: 'slack draft', summary: String(args.channel || '') + ' · ' + compactLine(args.message || '', 90) };
          case 'background_shell_run':
            return { badge: 'bg', summary: compactLine(args.title || args.command || '', 120) };
          case 'background_shell_cancel':
            return { badge: 'bg stop', summary: Array.isArray(args.ids) ? args.ids.join(', ') : '' };
          default: {
            var keys = Object.keys(args);
            var preview = '';
            for (var i = 0; i < keys.length; i++) {
              var val = args[keys[i]];
              if (typeof val === 'string' && val.trim()) {
                preview = compactLine(val, 120);
                break;
              }
            }
            if (!preview && keys.length > 0) {
              preview = compactLine(JSON.stringify(args), 110);
            }
            return { badge: name, summary: preview || fallbackText || '' };
          }
        }
      }

      function applyTheme(theme) {
        state.theme = theme === 'light' ? 'light' : 'dark';
        document.documentElement.dataset.theme = state.theme;
        writeStorage(THEME_KEY, state.theme);
        var btn = document.querySelector('[data-pe-action="toggle-theme"]');
        if (btn) {
          btn.textContent = state.theme === 'dark' ? '☀ Light' : '☾ Dark';
        }
      }

      function applySidebarCollapsed(collapsed) {
        state.sidebarCollapsed = Boolean(collapsed);
        document.body.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
        writeStorage(SIDEBAR_KEY, state.sidebarCollapsed ? '1' : '0');
        var btn = document.querySelector('[data-pe-action="toggle-sidebar"]');
        if (btn) {
          btn.setAttribute('aria-pressed', String(!state.sidebarCollapsed));
          btn.textContent = state.sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar';
        }
      }

      function setAllToolsOpen(open) {
        state.toolsOpen = Boolean(open);
        document.querySelectorAll('#messages .tool-execution').forEach(function(el) {
          el.classList.toggle('pe-open', state.toolsOpen);
          var btn = el.querySelector(':scope > .pe-tool-row');
          if (btn) btn.setAttribute('aria-expanded', String(state.toolsOpen));
        });
        var toggle = document.querySelector('[data-pe-action="toggle-tools"]');
        if (toggle) {
          toggle.setAttribute('aria-pressed', String(state.toolsOpen));
          toggle.textContent = state.toolsOpen ? 'Collapse tools' : 'Expand tools';
        }
      }

      function setAllThinkingOpen(open) {
        state.thinkingOpen = Boolean(open);
        document.querySelectorAll('#messages .thinking-block').forEach(function(el) {
          el.classList.toggle('pe-open', state.thinkingOpen);
          var btn = el.querySelector(':scope > .pe-thinking-toggle');
          if (btn) btn.setAttribute('aria-expanded', String(state.thinkingOpen));
        });
        var toggle = document.querySelector('[data-pe-action="toggle-thinking"]');
        if (toggle) {
          toggle.setAttribute('aria-pressed', String(state.thinkingOpen));
          toggle.textContent = state.thinkingOpen ? 'Hide thinking' : 'Show thinking';
        }
      }

      function createChevron() {
        var span = document.createElement('span');
        span.className = 'pe-chevron';
        span.textContent = '▸';
        span.setAttribute('aria-hidden', 'true');
        return span;
      }

      function makeCollapsible(container, tagText, tagClass, titleText, bodyNodes) {
        if (container.dataset.peEnhanced === '1') return;
        container.dataset.peEnhanced = '1';
        container.removeAttribute('onclick');
        container.classList.add('pe-collapsible');

        var headerBtn = document.createElement('button');
        headerBtn.type = 'button';
        headerBtn.className = 'pe-collapsible-header';
        headerBtn.setAttribute('aria-expanded', 'false');

        headerBtn.appendChild(createChevron());

        var tag = document.createElement('span');
        tag.className = 'pe-collapsible-tag' + (tagClass ? ' ' + tagClass : '');
        tag.textContent = tagText;
        headerBtn.appendChild(tag);

        var title = document.createElement('span');
        title.className = 'pe-collapsible-title';
        title.textContent = titleText;
        headerBtn.appendChild(title);

        var body = document.createElement('div');
        body.className = 'pe-collapsible-body';
        for (var i = 0; i < bodyNodes.length; i++) {
          body.appendChild(bodyNodes[i]);
        }

        headerBtn.addEventListener('click', function() {
          if (window.getSelection && window.getSelection().toString()) return;
          var next = !container.classList.contains('pe-open');
          container.classList.toggle('pe-open', next);
          headerBtn.setAttribute('aria-expanded', String(next));
        });

        container.innerHTML = '';
        container.appendChild(headerBtn);
        container.appendChild(body);
      }

      function enhanceToolElement(el) {
        if (el.dataset.peEnhanced === '1') return;
        el.dataset.peEnhanced = '1';

        var callId = el.id && el.id.indexOf('tool-call-') === 0 ? el.id.slice('tool-call-'.length) : '';
        var callInfo = callId ? sessionMeta.toolCalls.get(callId) : null;
        var isError = el.classList.contains('error');

        var fallbackCmd = el.querySelector(':scope > .tool-command');
        var fallbackHeader = el.querySelector(':scope > .tool-header');
        var fallbackText = fallbackCmd ? fallbackCmd.textContent : (fallbackHeader ? fallbackHeader.textContent : '');

        var summaryInfo;
        if (callInfo) {
          summaryInfo = summarizeTool(callInfo.name, callInfo.arguments, fallbackText);
        } else if (fallbackCmd) {
          summaryInfo = summarizeTool('bash', { command: fallbackCmd.textContent }, fallbackText);
        } else {
          var toolNameEl = el.querySelector(':scope > .tool-header .tool-name');
          var tName = toolNameEl ? toolNameEl.textContent.trim() : 'tool';
          var rest = fallbackText.replace(new RegExp('^' + tName.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&') + '\\s*'), '');
          summaryInfo = { badge: tName, summary: compactLine(rest, 130) };
        }

        // Auto-expand inner truncated previews so a single click on the row reveals full content.
        el.querySelectorAll('.tool-output.expandable').forEach(function(outEl) {
          var preview = outEl.querySelector(':scope > .output-preview');
          if (preview) preview.remove();
          var full = outEl.querySelector(':scope > .output-full');
          if (full) full.style.display = 'block';
          outEl.removeAttribute('onclick');
          outEl.classList.remove('expandable');
        });

        var body = document.createElement('div');
        body.className = 'pe-tool-body';
        while (el.firstChild) {
          body.appendChild(el.firstChild);
        }

        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'pe-tool-row';
        row.setAttribute('aria-expanded', String(state.toolsOpen));

        row.appendChild(createChevron());

        var badge = document.createElement('span');
        badge.className = 'pe-tool-badge';
        badge.textContent = summaryInfo.badge;
        row.appendChild(badge);

        if (summaryInfo.summary) {
          var summary = document.createElement('span');
          summary.className = 'pe-tool-summary';
          summary.textContent = summaryInfo.summary;
          summary.title = summaryInfo.summary;
          row.appendChild(summary);
        }

        var meta = document.createElement('span');
        meta.className = 'pe-tool-meta';
        if (isError) {
          var errBadge = document.createElement('span');
          errBadge.className = 'pe-tool-status-err';
          errBadge.textContent = 'error';
          meta.appendChild(errBadge);
        }
        var lineCount = callId ? sessionMeta.toolResultLines.get(callId) : 0;
        var metaText = summaryInfo.extraMeta || (lineCount && lineCount > 1 ? lineCount + 'L' : '');
        if (metaText) {
          var countEl = document.createElement('span');
          countEl.textContent = metaText;
          meta.appendChild(countEl);
        }
        if (meta.childNodes.length > 0) {
          row.appendChild(meta);
        }

        row.addEventListener('click', function() {
          if (window.getSelection && window.getSelection().toString()) return;
          var next = !el.classList.contains('pe-open');
          el.classList.toggle('pe-open', next);
          row.setAttribute('aria-expanded', String(next));
        });

        el.appendChild(row);
        el.appendChild(body);
        el.classList.toggle('pe-open', state.toolsOpen);
      }

      function enhanceThinkingElement(el) {
        if (el.dataset.peEnhanced === '1') return;
        el.dataset.peEnhanced = '1';

        var toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'pe-thinking-toggle';
        toggle.setAttribute('aria-expanded', String(state.thinkingOpen));
        toggle.appendChild(createChevron());
        var label = document.createElement('span');
        label.textContent = 'Thinking';
        toggle.appendChild(label);

        toggle.addEventListener('click', function() {
          var next = !el.classList.contains('pe-open');
          el.classList.toggle('pe-open', next);
          toggle.setAttribute('aria-expanded', String(next));
        });

        el.insertBefore(toggle, el.firstChild);
        el.classList.toggle('pe-open', state.thinkingOpen);
      }

      function enhanceCollapsibleBlocks(root) {
        root.querySelectorAll('.hook-message').forEach(function(el) {
          if (el.dataset.peEnhanced === '1') return;
          var typeEl = el.querySelector(':scope > .hook-type');
          var rawType = typeEl ? typeEl.textContent.replace(/^\\[|\\]$/g, '').trim() : 'note';
          var md = el.querySelector(':scope > .markdown-content');
          var firstLine = md ? compactLine((md.textContent || '').split('\\n').find(function(l) { return l.trim(); }) || '', 120) : '';
          var tagClass = rawType.indexOf('question') !== -1 ? 'pe-tag-warn' : (rawType.indexOf('result') !== -1 ? 'pe-tag-info' : '');
          var bodyNodes = [];
          Array.prototype.slice.call(el.children).forEach(function(child) {
            if (!child.classList.contains('hook-type') && !child.classList.contains('message-timestamp')) {
              bodyNodes.push(child);
            }
          });
          makeCollapsible(el, rawType, tagClass, firstLine || rawType, bodyNodes);
        });

        root.querySelectorAll('.compaction').forEach(function(el) {
          if (el.dataset.peEnhanced === '1') return;
          var collapsed = el.querySelector(':scope > .compaction-collapsed');
          var content = el.querySelector(':scope > .compaction-content');
          var title = collapsed ? compactLine(collapsed.textContent, 120) : 'Compacted context';
          makeCollapsible(el, 'compaction', 'pe-tag-warn', title, content ? [content] : []);
        });

        root.querySelectorAll('.skill-invocation').forEach(function(el) {
          if (el.dataset.peEnhanced === '1') return;
          var labelEl = el.querySelector(':scope > .skill-invocation-label');
          var content = el.querySelector(':scope > .skill-invocation-content');
          var skillName = labelEl ? labelEl.textContent.replace(/^\\[skill\\]\\s*/, '').trim() : 'skill';
          if (content) content.style.display = 'block';
          makeCollapsible(el, 'skill', '', skillName, content ? [content] : []);
        });

        root.querySelectorAll('.system-prompt').forEach(function(el) {
          if (el.dataset.peEnhanced === '1') return;
          var headerEl = el.querySelector(':scope > .system-prompt-header');
          var fullEl = el.querySelector(':scope > .system-prompt-full');
          var title = headerEl ? headerEl.textContent.trim() : 'System Prompt';
          var lineCount = fullEl && fullEl.textContent ? fullEl.textContent.split('\\n').length : 0;
          var summary = lineCount ? title + ' (' + lineCount + ' lines)' : title;
          makeCollapsible(el, 'system', 'pe-tag-info', summary, fullEl ? [fullEl] : []);
        });

        root.querySelectorAll('.tools-list').forEach(function(el) {
          if (el.dataset.peEnhanced === '1') return;
          var headerEl = el.querySelector(':scope > .tools-header');
          var contentEl = el.querySelector(':scope > .tools-content');
          var title = headerEl ? headerEl.textContent.trim() : 'Available Tools';
          var count = contentEl ? contentEl.querySelectorAll(':scope > .tool-item').length : 0;
          var summary = count ? title + ' (' + count + ')' : title;
          makeCollapsible(el, 'tools', 'pe-tag-info', summary, contentEl ? [contentEl] : []);
        });
      }

      function pillTone(label) {
        var lower = String(label || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        for (var i = 0; i < TONE_ORDER.length; i++) {
          var tone = TONE_ORDER[i];
          var words = TONE_WORDS[tone];
          for (var j = 0; j < words.length; j++) {
            var w = words[j];
            if (lower === w || (lower.indexOf(w) === 0 && (lower[w.length] === ' ' || lower[w.length] === ':'))) {
              return tone;
            }
          }
        }
        return 'neutral';
      }

      function decorateEmphasisPills(root) {
        var mdBlocks = root.querySelectorAll('.markdown-content');
        for (var i = 0; i < mdBlocks.length; i++) {
          var block = mdBlocks[i];
          if (block.dataset.pePills === '1') continue;
          block.dataset.pePills = '1';

          var walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
          var targets = [];
          var node;
          while ((node = walker.nextNode())) {
            if (!node.nodeValue || node.nodeValue.indexOf('[[') === -1) continue;
            var parent = node.parentElement;
            if (!parent || parent.closest('code, pre, script, style, .pe-pill')) continue;
            targets.push(node);
          }

          for (var j = 0; j < targets.length; j++) {
            var textNode = targets[j];
            var text = textNode.nodeValue;
            var regex = /\\[\\[([^\\[\\]\\n]{1,36})\\]\\]/g;
            var last = 0;
            var match;
            var frag = document.createDocumentFragment();
            var matched = false;
            while ((match = regex.exec(text))) {
              matched = true;
              if (match.index > last) {
                frag.appendChild(document.createTextNode(text.slice(last, match.index)));
              }
              var label = match[1].trim();
              var pill = document.createElement('span');
              pill.className = 'pe-pill pe-pill-' + pillTone(label);
              pill.textContent = label;
              frag.appendChild(pill);
              last = match.index + match[0].length;
            }
            if (matched) {
              if (last < text.length) {
                frag.appendChild(document.createTextNode(text.slice(last)));
              }
              textNode.parentNode.replaceChild(frag, textNode);
            }
          }
        }
      }

      function markToolStacks(messagesEl) {
        var entries = Array.prototype.slice.call(messagesEl.children);
        for (var i = 0; i < entries.length; i++) {
          var entry = entries[i];
          if (!entry.classList.contains('assistant-message')) continue;
          var hasText = Boolean(entry.querySelector(':scope > .assistant-text, :scope > .error-text'));
          var tools = entry.querySelectorAll(':scope > .tool-execution');
          entry.classList.toggle('pe-tool-only', !hasText && tools.length > 0);
          var lastChild = entry.lastElementChild;
          entry.classList.toggle('pe-ends-with-tool', Boolean(lastChild && lastChild.classList.contains('tool-execution')));
        }

        // Group adjacent tool rows (including across consecutive tool-only assistant messages).
        var runs = [];
        var currentRun = [];
        function flushRun() {
          if (currentRun.length > 0) {
            runs.push(currentRun);
            currentRun = [];
          }
        }

        for (var eIdx = 0; eIdx < entries.length; eIdx++) {
          var el = entries[eIdx];
          if (el.classList.contains('tool-execution')) {
            currentRun.push(el);
            continue;
          }
          if (!el.classList.contains('assistant-message')) {
            flushRun();
            continue;
          }
          var isToolOnly = el.classList.contains('pe-tool-only');
          if (!isToolOnly) flushRun();
          var children = Array.prototype.slice.call(el.children);
          for (var cIdx = 0; cIdx < children.length; cIdx++) {
            var child = children[cIdx];
            if (child.classList.contains('tool-execution')) {
              currentRun.push(child);
            } else if (child.classList.contains('assistant-text') || child.classList.contains('error-text')) {
              flushRun();
            }
          }
          if (!el.classList.contains('pe-ends-with-tool')) {
            flushRun();
          }
        }
        flushRun();

        for (var rIdx = 0; rIdx < runs.length; rIdx++) {
          var run = runs[rIdx];
          for (var k = 0; k < run.length; k++) {
            var tool = run[k];
            tool.classList.remove('pe-stack-top', 'pe-stack-mid', 'pe-stack-bot');
            if (run.length > 1) {
              if (k === 0) tool.classList.add('pe-stack-top');
              else if (k === run.length - 1) tool.classList.add('pe-stack-bot');
              else tool.classList.add('pe-stack-mid');
            }
          }
        }
      }

      function enhanceHeader() {
        var container = document.getElementById('header-container');
        if (!container || container.dataset.peHeaderDone === '1') return;
        container.dataset.peHeaderDone = '1';

        var headerEl = container.querySelector('.header');
        if (headerEl) {
          var h1 = headerEl.querySelector('h1');
          if (h1 && sessionMeta.name) {
            h1.textContent = sessionMeta.name;
            document.title = sessionMeta.name + ' · Pi Session';
            var sub = document.createElement('div');
            sub.className = 'pe-session-subtitle';
            sub.textContent = (sessionMeta.id || '') + (sessionMeta.cwd ? ' · ' + shortenPath(sessionMeta.cwd) : '');
            h1.insertAdjacentElement('afterend', sub);
          } else if (h1 && sessionMeta.cwd) {
            var cwdSub = document.createElement('div');
            cwdSub.className = 'pe-session-subtitle';
            cwdSub.textContent = shortenPath(sessionMeta.cwd);
            h1.insertAdjacentElement('afterend', cwdSub);
          }

          var actions = headerEl.querySelector('.help-actions');
          if (actions) {
            var origTools = actions.querySelector('[data-action="toggle-tools"]');
            if (origTools) {
              var newTools = document.createElement('button');
              newTools.type = 'button';
              newTools.className = 'header-toggle-btn';
              newTools.dataset.peAction = 'toggle-tools';
              newTools.title = 'Expand or collapse all tool calls (O)';
              newTools.setAttribute('aria-pressed', String(state.toolsOpen));
              newTools.textContent = state.toolsOpen ? 'Collapse tools' : 'Expand tools';
              newTools.addEventListener('click', function() { setAllToolsOpen(!state.toolsOpen); });
              origTools.replaceWith(newTools);
            }

            var origThinking = actions.querySelector('[data-action="toggle-thinking"]');
            if (origThinking) {
              var newThinking = document.createElement('button');
              newThinking.type = 'button';
              newThinking.className = 'header-toggle-btn';
              newThinking.dataset.peAction = 'toggle-thinking';
              newThinking.title = 'Show or hide thinking blocks (T)';
              newThinking.setAttribute('aria-pressed', String(state.thinkingOpen));
              newThinking.textContent = state.thinkingOpen ? 'Hide thinking' : 'Show thinking';
              newThinking.addEventListener('click', function() { setAllThinkingOpen(!state.thinkingOpen); });
              origThinking.replaceWith(newThinking);
            }

            var hiddenBtn = actions.querySelector('[data-action="toggle-hidden-messages"]');
            if (hiddenBtn && !sessionMeta.hasHiddenCustom) {
              hiddenBtn.style.display = 'none';
            }

            var sidebarBtn = document.createElement('button');
            sidebarBtn.type = 'button';
            sidebarBtn.className = 'pe-toolbar-btn';
            sidebarBtn.dataset.peAction = 'toggle-sidebar';
            sidebarBtn.title = 'Toggle sidebar (S)';
            sidebarBtn.setAttribute('aria-pressed', String(!state.sidebarCollapsed));
            sidebarBtn.textContent = state.sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar';
            sidebarBtn.addEventListener('click', function() { applySidebarCollapsed(!state.sidebarCollapsed); });

            var themeBtn = document.createElement('button');
            themeBtn.type = 'button';
            themeBtn.className = 'pe-toolbar-btn';
            themeBtn.dataset.peAction = 'toggle-theme';
            themeBtn.title = 'Switch color theme';
            themeBtn.textContent = state.theme === 'dark' ? '☀ Light' : '☾ Dark';
            themeBtn.addEventListener('click', function() { applyTheme(state.theme === 'dark' ? 'light' : 'dark'); });

            var downloadBtn = actions.querySelector('.download-json-btn');
            if (downloadBtn) {
              actions.insertBefore(sidebarBtn, downloadBtn);
              actions.insertBefore(themeBtn, downloadBtn);
            } else {
              actions.appendChild(sidebarBtn);
              actions.appendChild(themeBtn);
            }
          }
        }

        enhanceCollapsibleBlocks(container);
      }

      function enhanceMessages() {
        var messagesEl = document.getElementById('messages');
        if (!messagesEl) return;

        messagesEl.querySelectorAll('.tool-execution').forEach(enhanceToolElement);
        messagesEl.querySelectorAll('.thinking-block').forEach(enhanceThinkingElement);
        enhanceCollapsibleBlocks(messagesEl);
        decorateEmphasisPills(messagesEl);
        markToolStacks(messagesEl);
      }

      // Auto-expand a tool or collapsible card if navigated to directly from the sidebar/deep link.
      function expandHighlighted() {
        document.querySelectorAll('.tool-execution.highlight, .pe-collapsible.highlight').forEach(function(el) {
          el.classList.add('pe-open');
          var btn = el.querySelector(':scope > .pe-tool-row, :scope > .pe-collapsible-header');
          if (btn) btn.setAttribute('aria-expanded', 'true');
        });
      }

      var headerEl = document.getElementById('header-container');
      var messagesEl = document.getElementById('messages');

      if (headerEl) {
        new MutationObserver(function() {
          delete headerEl.dataset.peHeaderDone;
          enhanceHeader();
        }).observe(headerEl, { childList: true });
      }

      if (messagesEl) {
        new MutationObserver(function(records) {
          var needsEnhance = false;
          for (var i = 0; i < records.length; i++) {
            if (records[i].type === 'childList') needsEnhance = true;
            if (records[i].type === 'attributes' && records[i].attributeName === 'class') {
              expandHighlighted();
            }
          }
          if (needsEnhance) enhanceMessages();
        }).observe(messagesEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      }

      // Capture O / T / S shortcuts before Pi's built-in handler runs.
      document.addEventListener('keydown', function(e) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        var active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) {
          return;
        }
        var key = e.key.toLowerCase();
        if (key === 'o') {
          e.preventDefault();
          e.stopImmediatePropagation();
          setAllToolsOpen(!state.toolsOpen);
        } else if (key === 't') {
          e.preventDefault();
          e.stopImmediatePropagation();
          setAllThinkingOpen(!state.thinkingOpen);
        } else if (key === 's') {
          e.preventDefault();
          e.stopImmediatePropagation();
          applySidebarCollapsed(!state.sidebarCollapsed);
        }
      }, true);

      // Run synchronously on the initial render.
      enhanceHeader();
      enhanceMessages();
      setTimeout(expandHighlighted, 20);
    })();
`;
