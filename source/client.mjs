export function activate(api) {
  const { h, ref, computed, onMounted } = api.vue;
  const Button = api.ui?.Button || 'button';

  const DmLog = {
    props: ['context'],
    setup() {
      const rows = ref([]);
      const error = ref('');
      const busy = ref(false);
      const autoRunning = ref(false);
      const selected = ref('');

      async function load() {
        if (busy.value) return;
        busy.value = true;
        try {
          const result = await api.rpc('dm-log', { limit: 300 });
          rows.value = Array.isArray(result?.rows) ? result.rows : [];
          error.value = '';
          const list = conversations.value;
          if (!selected.value && list.length) selected.value = list[0].key;
          else if (selected.value && !list.some(c => c.key === selected.value)) selected.value = list[0]?.key || '';
        } catch {
          if (!api.signal.aborted) error.value = '读取角色私聊记录失败，请稍后再试。';
        } finally {
          busy.value = false;
        }
      }

      async function triggerAuto() {
        if (autoRunning.value) return;
        autoRunning.value = true;
        try {
          const result = await api.rpc('auto-contact');
          if (!result?.ok) {
            error.value = result?.reason === 'quota'
              ? 'Mod 模型额度未开启或已用完，无法主动联系。'
              : result?.reason === 'need-characters'
                ? '至少需要两个清醒的角色才能互相联系。'
                : '这次没有生成有效的主动联系，请稍后再试。';
          } else {
            error.value = '';
            await load();
          }
        } catch {
          if (!api.signal.aborted) error.value = '生成角色主动联系失败，请稍后再试。';
        } finally {
          autoRunning.value = false;
        }
      }

      const conversations = computed(() => {
        const map = new Map();
        const names = new Map();
        for (const r of rows.value) {
          names.set(r.fromId, r.fromName);
          names.set(r.toId, r.toName);
        }
        for (const r of rows.value) {
          const a = Math.min(r.fromId, r.toId);
          const b = Math.max(r.fromId, r.toId);
          const key = `${a}-${b}`;
          if (!map.has(key)) map.set(key, { key, a, b, aName: names.get(a) || '角色', bName: names.get(b) || '角色', rows: [] });
          map.get(key).rows.push(r);
        }
        return [...map.values()]
          .map(c => ({ ...c, last: c.rows[c.rows.length - 1], count: c.rows.length }))
          .sort((x, y) => (y.last?.id || 0) - (x.last?.id || 0));
      });

      const current = computed(() => conversations.value.find(c => c.key === selected.value) || null);

      const fmt = (s) => String(s || '').replace('T', ' ').slice(0, 16);

      onMounted(load);

      return () => h('section', {
        style: {
          padding: '20px',
          maxWidth: '1100px',
          margin: '0 auto',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
        },
      }, [
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' } }, [
          h('div', null, [
            h('h2', { style: { margin: '0 0 4px', fontSize: '20px' } }, '角色私聊'),
            h('p', { style: { margin: 0, opacity: 0.7, fontSize: '13px' } }, '记录角色之间互相传话和主动联系的私聊过程；这些内容也会进入双方记忆。'),
          ]),
          h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
            h(Button, { onClick: triggerAuto, disabled: busy.value || autoRunning.value, loading: autoRunning.value }, () => (autoRunning.value ? '联系中…' : '让她们聊一次')),
            h(Button, { onClick: load, disabled: busy.value || autoRunning.value }, () => (busy.value ? '刷新中…' : '刷新')),
          ]),
        ]),
        error.value ? h('p', { style: { color: '#c0392b' } }, error.value) : null,
        conversations.value.length === 0
          ? h('p', { style: { opacity: 0.7 } }, '暂时没有角色私聊记录。')
          : h('div', {
            style: {
              display: 'grid',
              gridTemplateColumns: 'minmax(180px, 280px) minmax(0, 1fr)',
              gap: '14px',
              alignItems: 'start',
            },
          }, [
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              conversations.value.map((c) => h('button', {
                key: c.key,
                type: 'button',
                onClick: () => { selected.value = c.key; },
                style: {
                  textAlign: 'left',
                  border: selected.value === c.key ? '1px solid #6b8afd' : '1px solid rgba(127,127,127,0.3)',
                  borderRadius: '10px',
                  padding: '10px 12px',
                  background: selected.value === c.key ? 'rgba(107,138,253,0.12)' : 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  font: 'inherit',
                },
              }, [
                h('div', { style: { fontWeight: 600 } }, `${c.aName} ↔ ${c.bName}`),
                h('div', { style: { fontSize: '12px', opacity: 0.7, marginTop: '4px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
                  `${c.count} 条 · ${c.last?.content || ''}`),
              ])),
            ),
            current.value
              ? h('div', {
                style: {
                  border: '1px solid rgba(127,127,127,0.3)',
                  borderRadius: '10px',
                  padding: '14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                  minHeight: '200px',
                },
              }, [
                h('h3', { style: { margin: 0, fontSize: '16px' } }, `${current.value.aName} ↔ ${current.value.bName}`),
                ...current.value.rows.map((r) => h('article', {
                  key: r.id,
                  style: {
                    border: '1px solid rgba(127,127,127,0.25)',
                    borderRadius: '10px',
                    padding: '10px 12px',
                    lineHeight: 1.6,
                  },
                }, [
                  h('div', { style: { display: 'flex', gap: '8px', opacity: 0.75, fontSize: '12px', flexWrap: 'wrap' } }, [
                    h('strong', null, `${r.fromName} → ${r.toName}`),
                    h('span', null, r.kind === 'question' ? '询问' : r.kind === 'reply' ? '回应' : r.kind === 'auto' ? '主动联系' : r.kind === 'auto_reply' ? '主动回应' : r.kind || ''),
                    h('span', null, fmt(r.createdAt)),
                  ]),
                  h('div', { style: { marginTop: '6px', whiteSpace: 'pre-wrap' } }, r.content || ''),
                ])),
              ])
              : null,
          ]),
      ]);
    },
  };

  api.navbar.add({
    id: 'dm-log',
    title: '角色私聊',
    icon: 'note',
    component: DmLog,
    after: 'gallery',
    wide: true,
  });
}
