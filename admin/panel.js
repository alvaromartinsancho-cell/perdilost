const $ = (selector) => document.querySelector(selector);
const titles = { dashboard:'Resumen', codes:'Códigos', items:'Objetos', owners:'Propietarios', reports:'Avisos', cycles:'Recuperaciones', outbox:'Comunicaciones', drafts:'Borradores', activity:'Actividad', reputation:'Valoraciones', operations:'Estado y copias', profile:'Mi perfil' };
const subtitles = {
  codes:'Consulta códigos, sus estados y el objeto asociado.', items:'Objetos registrados y su historial.', owners:'Datos de contacto protegidos: abre una ficha solo cuando sea necesario.',
  reports:'Avisos de objetos encontrados y decisiones pendientes.', cycles:'Pérdidas y recuperaciones, con el estado histórico realmente disponible.',
  outbox:'Eventos automáticos. Los reintentos y envíos están desactivados aquí.', drafts:'Prepara mensajes sin enviarlos.', activity:'Accesos y cambios administrativos.'
};
const columns = {
  codes:[['code','Código'],['status','Estado'],['batch_id','Lote'],['created_at','Creado']],
  items:[['code','Código'],['description','Descripción'],['is_recovered','Recuperado'],['created_at','Registro']],
  owners:[['owner_name','Nombre'],['code','Código'],['contact_info','Contacto'],['created_at','Registro']],
  reports:[['code','Código'],['review_state','Revisión'],['email_sent','Correo marcado'],['created_at','Recibido']],
  cycles:[['code','Código'],['cycle_number','Ciclo'],['state','Estado'],['opened_at','Apertura'],['closed_at','Cierre']],
  outbox:[['code','Código'],['kind','Tipo'],['status','Estado'],['attempts','Intentos'],['created_at','Creado']],
  drafts:[['subject','Asunto'],['template','Plantilla'],['language','Idioma'],['status','Estado'],['created_at','Creado']],
  activity:[['action','Acción'],['result','Resultado'],['subject_type','Tipo'],['created_at','Fecha']]
};
const metricLabels = { codes:'Códigos totales',available:'Disponibles',registered:'Registrados',deactivated:'Desactivados',items:'Objetos',reports:'Avisos',recovered:'Recuperados',pendingRecovery:'Recuperación pendiente',openCycles:'Pérdidas abiertas',closedCycles:'Ciclos cerrados',pendingMail:'Correos pendientes',sentMail:'Correos enviados',failedMail:'Correos fallidos',incidents:'Accesos denegados' };
const friendly = {available:'Disponible',ready_to_print:'Para imprimir',active:'Activo',registered:'Registrado',deactivated:'Desactivado',retired:'Retirado',open:'Abierto',closed:'Cerrado',legacy_unknown:'Histórico desconocido',pending:'Pendiente',pending_legacy:'Pendiente histórico',associated:'Asociado',old_episode:'Episodio anterior',new_loss:'Nueva pérdida',sent:'Enviado',failed:'Fallido',leased:'En proceso',draft:'Borrador',true:'Sí',false:'No',null:'Sin dato'};
const templates = {
  welcome:{es:['Bienvenida a Perdilost','Hola [NOMBRE]:\n\nEste es un borrador de bienvenida. Revisa los datos y la base jurídica antes de utilizarlo.'],en:['Welcome to Perdilost','Hello [NAME],\n\nThis welcome message is a draft. Review the details and legal basis before use.']},
  registration:{es:['Registro de código [CÓDIGO]','Hola [NOMBRE]:\n\nSe ha preparado la confirmación del registro del código [CÓDIGO].'],en:['Code registration [CODE]','Hello [NAME],\n\nA registration confirmation for code [CODE] has been prepared.']},
  found:{es:['Aviso sobre un objeto','Hola [NOMBRE]:\n\nSe ha preparado un aviso relacionado con [CÓDIGO]. Revisa el contenido antes de contactar.'],en:['Notice about an item','Hello [NAME],\n\nA notice concerning [CODE] has been prepared. Review it before contacting anyone.']},
  reminder:{es:['Recordatorio de recuperación','Hola [NOMBRE]:\n\nEste recordatorio de recuperación es solo un borrador.'],en:['Recovery reminder','Hello [NAME],\n\nThis recovery reminder is only a draft.']},
  recovered:{es:['Confirmación de recuperación','Hola [NOMBRE]:\n\nSe ha preparado una confirmación relativa a [CÓDIGO].'],en:['Recovery confirmation','Hello [NAME],\n\nA confirmation concerning [CODE] has been prepared.']},
  review:{es:['Revisión de una nueva pérdida','Hola [NOMBRE]:\n\nRevisa el episodio vinculado a [CÓDIGO] antes de decidir.'],en:['Review of a new loss','Hello [NAME],\n\nReview the episode linked to [CODE] before making a decision.']},
  support:{es:['Respuesta de soporte','Hola:\n\nGracias por contactar con Perdilost. Esta respuesta está pendiente de revisión.'],en:['Support reply','Hello,\n\nThank you for contacting Perdilost. This reply is awaiting review.']},
  rating:{es:['Valoración voluntaria','Hola [NOMBRE]:\n\nEsta solicitud voluntaria es solo una propuesta y requiere validación legal.'],en:['Voluntary feedback','Hello [NAME],\n\nThis voluntary request is only a proposal and requires legal review.']}
};
const state = { section:'dashboard', csrf:null, page:1, order:'desc', lastSummary:null, identityMode:false, readOnly:false, role:'owner' };
function node(tag, className='', text='') { const el=document.createElement(tag); if(className) el.className=className; if(text!==undefined&&text!==null) el.textContent=String(text); return el; }
function fmt(value,key='') {
  if(value===null||value===undefined||value==='') return 'Sin dato';
  if(typeof value==='boolean') return friendly[String(value)];
  if(key.endsWith('_at')||key==='created_at'||key==='recorded_at'||key==='month') { const date=new Date(value); return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat('es-ES',{dateStyle:'medium',timeStyle:key==='month'?undefined:'short'}).format(date); }
  return friendly[String(value)] || String(value);
}
function notice(message) { const el=$('#notice'); el.textContent=message; el.hidden=false; clearTimeout(notice.timer); notice.timer=setTimeout(()=>{el.hidden=true;},6500); }
async function api(path, options={}) {
  const headers={...(options.headers||{})};
  if(options.method==='POST') { headers['Content-Type']='application/json'; headers['X-Admin-CSRF']=state.csrf || ''; }
  const response=await fetch('/admin/api/'+path,{credentials:'same-origin',cache:'no-store',...options,headers});
  if(response.status===401) { location.assign('/admin/login'); throw Error('Sesión caducada.'); }
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw Error(data.error||'No se pudo completar la operación.');
  return data;
}
function setSection(section) {
  state.section=section; state.page=1; $('#top-title').textContent=titles[section];
  $('#page-title').textContent=section==='dashboard'?'Tu servicio, de un vistazo':titles[section];
  $('#page-subtitle').textContent=subtitles[section]||'Información preparada para esta primera versión privada.';
  document.querySelectorAll('#nav button').forEach(button=>button.classList.toggle('active',button.dataset.section===section));
  $('#sidebar').classList.remove('open'); $('#menu').setAttribute('aria-expanded','false');
  $('#search-results').hidden=true;
  if(section==='dashboard') dashboard(); else if(columns[section]) listing(); else if(section==='reputation') reputation(); else if(section==='profile') profile(); else operations();
}
function box(title) { const section=node('section','panel'); section.append(node('h2','',title)); return section; }
async function dashboard() {
  const view=$('#view'); view.replaceChildren(node('p','muted','Cargando indicadores…'));
  try {
    const data=await api('summary'); state.lastSummary=data; view.replaceChildren();
    const grid=node('div','metrics');
    for(const [key,label] of Object.entries(metricLabels)) { const card=node('div','metric'); card.append(node('span','label',label),node('strong','',data.counts[key]??'—')); grid.append(card); }
    view.append(grid);
    const lower=node('div','section-grid'); const trend=box('Evolución mensual');
    trend.append(node('p','',`Objetos + avisos según fechas registradas en ${state.readOnly?'Production':'staging'}. Los periodos sin datos se muestran como cero.`));
    const bars=node('div','bars'); const max=Math.max(1,...(data.monthly||[]).map(row=>Number(row.items)+Number(row.reports)));
    for(const row of data.monthly||[]) { const line=node('div','bar-row'); line.append(node('span','',fmt(row.month,'month'))); const track=node('div','bar-track'); const fill=node('div','bar-fill'); fill.style.width=`${Math.max(0,100*(Number(row.items)+Number(row.reports))/max)}%`; track.append(fill); line.append(track,node('strong','',Number(row.items)+Number(row.reports))); bars.append(line); }
    trend.append(bars);
    const quick=box('Accesos rápidos'); const links=node('div','quick-list');
    for(const [section,label] of [['reports','Revisar avisos pendientes →'],['cycles','Consultar ciclos de pérdida →'],['outbox','Ver estado de comunicaciones →'],...(!state.readOnly?[['drafts','Preparar un borrador →']]:[])]) { const button=node('button','quick',label); button.addEventListener('click',()=>setSection(section)); links.append(button); }
    quick.append(links); lower.append(trend,quick); view.append(lower);
    const latest=box('Últimos acontecimientos');const timeline=node('div','timeline');
    for(const row of [...(data.latestReports||[]).map(x=>({date:x.created_at,label:`Aviso ${x.code} · ${fmt(x.review_state)}`})),...(data.latestCycles||[]).map(x=>({date:x.recorded_at,label:`Ciclo ${x.code} · ${fmt(x.state)}`}))].sort((a,b)=>new Date(b.date)-new Date(a.date)).slice(0,8)) timeline.append(node('div','',`${fmt(row.date,'created_at')} · ${row.label}`));
    latest.append(timeline.children.length?timeline:node('p','muted','Aún no hay acontecimientos.'));view.append(latest);
    const info=box('Indicadores y límites'); info.append(node('p','','Las recuperaciones se cuentan solo cuando consta la confirmación. Las fechas históricas desconocidas no se estiman. El promedio de tiempo de recuperación se omite porque el inicio real de la pérdida no siempre consta. Los correos ambiguos requieren revisión manual; este panel nunca los reenvía.'));
    const exportButton=node('button','secondary','Descargar indicadores agregados CSV'); exportButton.addEventListener('click',()=>exportSummary()); info.append(exportButton); view.append(info);
  } catch(error) { view.replaceChildren(node('p','notice',error.message)); }
}
function exportSummary() {
  if(!state.lastSummary) return;
  const rows=[['indicador','cantidad'],...Object.entries(state.lastSummary.counts).map(([key,value])=>[metricLabels[key]||key,value])];
  const csv=rows.map(row=>row.map(cell=>'"'+String(cell).replaceAll('"','""')+'"').join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'})); const a=node('a'); a.href=url; a.download=`perdilost-${state.readOnly?'production':'staging'}-indicadores.csv`; a.click(); setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function filterInput(type,placeholder) { const el=node('input'); el.type=type; if(placeholder) el.placeholder=placeholder; return el; }
async function listing() {
  const section=state.section; const view=$('#view'); view.replaceChildren();
  const panel=box(section==='outbox'?'Eventos del outbox':titles[section]);
  const filters=node('form','filters'); filters.addEventListener('submit',event=>{event.preventDefault();state.page=1;loadTable(section,filters,tableArea);});
  const q=filterInput('search','Buscar en esta sección'); q.name='q'; q.setAttribute('aria-label','Buscar en esta sección'); filters.append(q);
  if(!['owners'].includes(section)) { const stateSelect=node('select'); stateSelect.name='state'; stateSelect.setAttribute('aria-label','Filtrar por estado'); stateSelect.append(new Option('Todos los estados',''));
    const options={codes:['available','ready_to_print','active','registered','deactivated','retired'],items:['true','false'],reports:['associated','pending','pending_legacy','old_episode','new_loss'],cycles:['open','closed','legacy_unknown'],outbox:['pending','leased','sent','failed'],drafts:['draft'],activity:['ok','denied','error']}[section]||[];
    for(const value of options) stateSelect.append(new Option(fmt(value),value)); filters.append(stateSelect); }
  for(const name of ['from','to']) { const input=filterInput('date'); input.name=name; input.setAttribute('aria-label',name==='from'?'Desde':'Hasta'); filters.append(input); }
  const submit=node('button','secondary','Aplicar filtros'); submit.type='submit'; filters.append(submit); panel.append(filters);
  const tableArea=node('div'); panel.append(tableArea); view.append(panel);
  if(section==='codes') { const help=box('Operaciones de códigos'); help.append(node('p','','Generación individual y por lotes, etiquetas QR, desactivación y reactivación: propuestas preparadas. No se activan hasta aprobar las reglas de negocio y permisos. La unicidad del código ya la garantiza la base de datos. No hay eliminación definitiva.'));const exportButton=node('button','secondary','Exportar hasta 500 códigos (CSV)');exportButton.addEventListener('click',()=>{location.href='/admin/api/export-codes';});help.append(exportButton);view.append(help); }
  if(section==='drafts' && !state.readOnly) view.append(draftForm());
  loadTable(section,filters,tableArea);
}
async function loadTable(section,filters,area) {
  area.replaceChildren(node('p','muted','Cargando…'));
  const params=new URLSearchParams({kind:section,page:String(state.page),order:state.order});
  for(const field of new FormData(filters).entries()) if(field[1]) params.set(...field);
  try {
    const data=await api('list?'+params); if(state.section!==section) return;
    area.replaceChildren(); if(!data.rows.length) { area.append(node('p','empty','No hay resultados con estos filtros.')); return; }
    const wrap=node('div','table-wrap'), table=node('table'); const thead=node('thead'), head=node('tr');
    for(const [,label] of columns[section]) head.append(node('th','',label)); head.append(node('th','','Ficha')); thead.append(head); table.append(thead);
    const tbody=node('tbody'); for(const row of data.rows) { const tr=node('tr');
      for(const [key] of columns[section]) { const td=node('td'); if(['status','review_state','state'].includes(key)) td.append(node('span','pill '+pillClass(row[key]),fmt(row[key],key))); else td.textContent=fmt(row[key],key); tr.append(td); }
      const td=node('td'), button=node('button','row-button','Abrir'); button.addEventListener('click',()=>openDetail(section,row.id)); td.append(button); tr.append(td); tbody.append(tr); }
    table.append(tbody);wrap.append(table);area.append(wrap);
    const pagination=node('div','pagination'); const previous=node('button','secondary','Anterior'); previous.disabled=state.page===1; previous.addEventListener('click',()=>{state.page--;loadTable(section,filters,area);});
    const next=node('button','secondary','Siguiente');next.disabled=!data.hasMore;next.addEventListener('click',()=>{state.page++;loadTable(section,filters,area);});
    pagination.append(previous,node('span','',`Página ${data.page}`),next);area.append(pagination);
  } catch(error) { area.replaceChildren(node('p','notice',error.message)); }
}
function pillClass(value) { if(['available','registered','closed','sent','ok','associated'].includes(value)) return 'good'; if(['failed','denied','deactivated'].includes(value)) return 'bad'; return 'warn'; }
async function openDetail(kind,id) {
  const dialog=$('#detail-dialog'), content=$('#detail-content'); $('#detail-title').textContent=titles[kind]+' · ficha'; content.replaceChildren(node('p','muted','Cargando ficha…')); dialog.showModal();
  try {
    const data=await api('detail?'+new URLSearchParams({kind,id:String(id)})); content.replaceChildren(); const grid=node('dl','detail-grid');
    for(const [key,value] of Object.entries(data.row)) { const field=node('div','detail-field');field.append(node('dt','',key.replaceAll('_',' ')),node('dd','',fmt(value,key)));grid.append(field); } content.append(grid);
    for(const [key,rows] of Object.entries(data.related||{})) { if(!Array.isArray(rows)||!rows.length) continue; content.append(node('div','divider')); const section=node('section');section.append(node('h3','',({item:'Objeto asociado',reports:'Avisos',cycles:'Ciclos',events:'Comunicaciones',notes:'Notas internas'})[key]||key)); const list=node('div','timeline');
      for(const row of rows) list.append(node('div','',Object.entries(row).filter(([field])=>!['id','loss_cycle_id'].includes(field)).map(([field,value])=>`${field.replaceAll('_',' ')}: ${fmt(value,field)}`).join(' · '))); section.append(list);content.append(section); }
    if(!state.readOnly && state.role!=='reader' && ['codes','items','owners','reports','cycles','outbox'].includes(kind)) content.append(noteForm(kind,id));
  } catch(error) { content.replaceChildren(node('p','notice',error.message)); }
}
function noteForm(kind,id) {
  const section=node('section');section.append(node('div','divider'),node('h3','','Añadir nota interna'));
  const form=node('form','form-grid'); const label=node('label','','Nota'); const textarea=node('textarea');textarea.required=true;textarea.maxLength=2000;label.append(textarea);const submit=node('button','primary','Guardar nota');submit.type='submit';form.append(label,submit);
  form.addEventListener('submit',async event=>{event.preventDefault();submit.disabled=true;try { await api('note',{method:'POST',body:JSON.stringify({subject_type:({codes:'code',items:'item',owners:'owner',reports:'report',cycles:'cycle',outbox:'communication'})[kind],subject_id:String(id),body:textarea.value})});$('#detail-dialog').close();notice('Nota guardada.'); } catch(error){notice(error.message);}finally{submit.disabled=false;}});
  section.append(form);return section;
}
function draftForm() {
  const section=box('Preparar un mensaje');section.append(node('p','draft-info','Solo borrador: no hay botón de envío ni conexión con el emisor de correo. Utiliza destinatarios ficticios en esta Preview.'));
  const form=node('form','form-grid'); const select=(name,label,values)=>{const wrapper=node('label','',label),el=node('select');el.name=name;for(const [value,title] of values)el.append(new Option(title,value));wrapper.append(el);form.append(wrapper);return el;};
  const templateSelect=select('template','Plantilla',[['welcome','Bienvenida'],['registration','Registro'],['found','Objeto encontrado'],['reminder','Recordatorio'],['recovered','Recuperación'],['review','Nueva pérdida'],['support','Soporte'],['rating','Valoración voluntaria']]);
  const languageSelect=select('language','Idioma',[['es','Español'],['en','English']]);select('subject_type','Tipo relacionado',[['support','Soporte'],['code','Código'],['item','Objeto'],['report','Aviso']]);
  const field=(name,label,max,type='text')=>{const wrapper=node('label','',label),input=type==='textarea'?node('textarea'):filterInput(type);input.name=name;input.required=true;input.maxLength=max;wrapper.append(input);form.append(wrapper);return input;};
  field('subject_id','Referencia ficticia',100);field('recipient_hint','Destinatario ficticio @example.invalid',180,'email').required=false;const subjectField=field('subject','Asunto',180);const bodyField=field('body','Mensaje',6000,'textarea');
  const applyTemplate=()=>{const [subject,body]=templates[templateSelect.value][languageSelect.value];subjectField.value=subject;bodyField.value=body;};templateSelect.addEventListener('change',applyTemplate);languageSelect.addEventListener('change',applyTemplate);applyTemplate();
  const preview=node('div','demo-box','La vista previa aparecerá aquí.');const previewButton=node('button','secondary','Previsualizar');previewButton.type='button';previewButton.addEventListener('click',()=>{const data=Object.fromEntries(new FormData(form));preview.replaceChildren(node('strong','',data.subject||'Sin asunto'),node('p','',data.body||'Sin mensaje'));});
  const save=node('button','primary','Guardar borrador');save.type='submit';form.append(previewButton,preview,save);
  form.addEventListener('submit',async event=>{event.preventDefault();save.disabled=true;try{const data=Object.fromEntries(new FormData(form));await api('draft',{method:'POST',body:JSON.stringify(data)});form.reset();preview.textContent='Borrador guardado; no enviado.';notice('Borrador guardado sin enviar correo.');listing();}catch(error){notice(error.message);}finally{save.disabled=false;}});
  section.append(form);return section;
}
async function profile() {
  const view=$('#view');view.replaceChildren(node('p','muted','Cargando perfil…'));
  if(!state.identityMode){view.replaceChildren(node('p','muted','El perfil individual se habilita en la Preview E20.'));return;}
  try {
    const [data,securityState]=await Promise.all([api('identity/profile'),api('identity/state')]);view.replaceChildren();
    const profilePanel=box('Datos personales y preferencias');
    const form=node('form','form-grid');
    const nameLabel=node('label','','Nombre');const name=node('input');name.name='name';name.required=true;name.maxLength=120;name.value=data.name||'';nameLabel.append(name);
    const emailLabel=node('label','','Correo electrónico verificado');const email=node('input');email.type='email';email.value=data.email||'';email.readOnly=true;emailLabel.append(email);
    const localeLabel=node('label','','Idioma preferido');const locale=node('select');locale.name='locale';locale.append(new Option('Español','es'),new Option('English','en'));locale.value=data.locale;localeLabel.append(locale);
    const notifyLabel=node('label','','Preferencia para futuros avisos de seguridad (sin correo activo)');const notify=node('input');notify.type='checkbox';notify.checked=data.notifySecurity;notifyLabel.append(notify);
    const save=node('button','primary','Guardar perfil');save.type='submit';
    form.append(nameLabel,emailLabel,localeLabel,notifyLabel,save);
    form.addEventListener('submit',async event=>{event.preventDefault();save.disabled=true;try{await api('identity/profile',{method:'POST',body:JSON.stringify({name:name.value,locale:locale.value,notifySecurity:notify.checked})});notice('Perfil actualizado.');}catch(error){notice(error.message);}finally{save.disabled=false;}});
    profilePanel.append(form);view.append(profilePanel);
    const sessionsPanel=box('Sesiones activas');sessionsPanel.append(node('p','','Puedes cerrar el acceso de un dispositivo sin cambiar tu contraseña.'));
    const sessions=node('div','session-list');
    for(const entry of data.sessions||[]){const row=node('div','session-row');const detail=node('div');detail.append(node('strong','',entry.current?'Este dispositivo':'Otro dispositivo'),node('small','',`${entry.agent_hint||'Navegador'} · Último uso: ${fmt(entry.last_seen_at,'last_seen_at')}`));
      const revoke=node('button','secondary',entry.current?'Cerrar esta sesión':'Revocar');revoke.type='button';revoke.addEventListener('click',async()=>{if(!confirm('¿Cerrar esta sesión?'))return;revoke.disabled=true;try{await api('identity/revoke',{method:'POST',body:JSON.stringify({session:entry.id})});if(entry.current)location.assign('/admin/login');else{notice('Sesión revocada.');profile();}}catch(error){notice(error.message);revoke.disabled=false;}});row.append(detail,revoke);sessions.append(row);}
    sessionsPanel.append(sessions);const all=node('button','secondary','Cerrar sesión en todos los dispositivos');all.type='button';all.addEventListener('click',async()=>{if(!confirm('¿Cerrar todas tus sesiones?'))return;try{await api('identity/logout',{method:'POST',body:JSON.stringify({all:true})});location.assign('/admin/login');}catch(error){notice(error.message);}});sessionsPanel.append(all);view.append(sessionsPanel);
    const security=box('Contraseña y seguridad');security.append(node('p','','El segundo factor es obligatorio para acceder a las funciones administrativas. Al cambiar la contraseña se cerrarán todas tus sesiones.'));
    const passwordForm=node('form','form-grid');const passwordLabel=node('label','','Nueva contraseña');const password=node('input');password.type='password';password.autocomplete='new-password';password.required=true;password.minLength=14;password.maxLength=200;passwordLabel.append(password);
    const change=node('button','primary','Cambiar contraseña');change.type='submit';passwordForm.append(passwordLabel,change);passwordForm.addEventListener('submit',async event=>{event.preventDefault();if(!confirm('¿Cambiar la contraseña y cerrar todas tus sesiones?'))return;change.disabled=true;try{await api('identity/change-password',{method:'POST',body:JSON.stringify({password:password.value})});password.value='';location.assign('/admin/login');}catch(error){notice(error.message);change.disabled=false;}});security.append(passwordForm);
    const verified=securityState.factors.filter(f=>f.status==='verified');
    const backup=box('Autenticador de respaldo');backup.append(node('p','',verified.length>1?'Hay dos autenticadores verificados. Puedes escoger cualquiera al iniciar sesión.':'Añade un segundo autenticador en otro dispositivo para conservar el acceso si pierdes el primero.'));
    if(verified.length===1){const start=node('button','secondary','Añadir autenticador de respaldo');const setup=node('div','backup-setup');setup.hidden=true;
      const qr=node('img');qr.alt='QR del autenticador de respaldo';qr.width=220;qr.height=220;
      const secret=node('output','backup-secret');const form=node('form','form-grid');const label=node('label','','Código de seis cifras del respaldo');const code=node('input');code.inputMode='numeric';code.pattern='[0-9]{6}';code.maxLength=6;code.required=true;label.append(code);const verify=node('button','primary','Verificar respaldo');verify.type='submit';form.append(label,verify);setup.append(node('p','','Escanea el QR con otro dispositivo y guarda allí el acceso. Esta clave se muestra solo ahora.'),qr,secret,form);
      let factorId=null;start.addEventListener('click',async()=>{start.disabled=true;try{const result=await api('identity/backup-enroll',{method:'POST',body:'{}'});factorId=result.factorId;qr.src='data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(result.qrCode)));secret.textContent=result.secret;setup.hidden=false;start.hidden=true;}catch(error){notice(error.message);start.disabled=false;}});
      form.addEventListener('submit',async event=>{event.preventDefault();verify.disabled=true;try{const challenge=await api('identity/challenge',{method:'POST',body:JSON.stringify({factorId})});await api('identity/verify',{method:'POST',body:JSON.stringify({factorId,challengeId:challenge.challengeId,code:code.value})});code.value='';secret.textContent='';notice('Autenticador de respaldo verificado.');profile();}catch(error){notice(error.message);code.value='';verify.disabled=false;}});
      backup.append(start,setup);}
    security.append(backup,node('p','muted','La recuperación por correo se activará después de verificar la cuenta, el emisor y la autorización de envío.'));view.append(security);
  } catch(error){view.replaceChildren(node('p','notice',error.message));}
}
function reputation() {const view=$('#view');view.replaceChildren();const panel=box('Valoraciones y testimonios · prototipo');panel.append(node('p','','Aún no existe un modelo de datos aprobado ni testimonios reales. La solicitud de valoración, la moderación y las plataformas externas requieren decisión jurídica y funcional.'));const card=node('div','demo-box');card.append(node('strong','','Ejemplo de diseño — contenido ficticio'),node('p','','Una futura valoración voluntaria aparecería aquí tras consentimiento verificable. No se almacena ni publica ninguna opinión en esta versión.'));panel.append(card);view.append(panel);}
function operations() {const view=$('#view');view.replaceChildren();const panel=box('Operaciones seguras');panel.append(node('p','',state.readOnly?'Este panel consulta perdilost-prod. Las operaciones de negocio y los envíos reales permanecen bloqueados. La restauración no se realiza desde la interfaz.':'Esta Preview utiliza únicamente perdilost-staging Free. Los datos de demostración no representan Production. El estado de copias de seguridad de Production no se consulta desde este panel.'));const items=state.readOnly?['Copias: custodia y reversión documentadas fuera del panel.','Protección: sesión administrativa individual y segundo factor; no requiere Vercel Authentication.','Correo real: desactivado.','Cambios de negocio: bloqueados inicialmente.']:['Copias: consulta documental; no hay restauración desde la interfaz.','Protección: autenticación Vercel más sesión administrativa independiente.','Correo real: desactivado; borradores aislados del outbox.','Solicitudes de privacidad: preparar y registrar nota interna; sin borrado automático.','Cambios delicados: exportación personal, generación, reintentos y desactivación requieren reglas y autorización antes de activarse.'];const list=node('ul');for(const item of items)list.append(node('li','',item));panel.append(list);view.append(panel);}
async function search() {const q=$('#global-search').value.trim(), results=$('#search-results');if(q.length<2){results.hidden=true;notice('Escribe al menos dos caracteres.');return;}results.hidden=false;results.replaceChildren(node('p','muted','Buscando…'));try{const data=await api('search?'+new URLSearchParams({q}));results.replaceChildren();let total=0;for(const [kind,rows] of Object.entries(data.groups)){if(!rows.length)continue;total+=rows.length;const section=node('section','search-group');section.append(node('h3','',titles[kind]));for(const row of rows){const button=node('button','secondary',row.code||row.subject||row.action||row.id);button.addEventListener('click',()=>openDetail(kind,row.id));section.append(button);}results.append(section);}if(!total)results.append(node('p','muted','Sin resultados.'));}catch(error){results.replaceChildren(node('p','notice',error.message));}}
document.querySelectorAll('#nav button').forEach(button=>button.addEventListener('click',()=>setSection(button.dataset.section)));
$('#menu').addEventListener('click',()=>{const open=$('#sidebar').classList.toggle('open');$('#menu').setAttribute('aria-expanded',String(open));});
$('#close-detail').addEventListener('click',()=>$('#detail-dialog').close());$('#detail-dialog').addEventListener('click',event=>{if(event.target===$('#detail-dialog'))event.target.close();});
$('#search-button').addEventListener('click',search);$('#global-search').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();search();}});
$('#logout').addEventListener('click',async()=>{try{await api(state.identityMode?'identity/logout':'logout',{method:'POST',body:'{}'});location.assign('/admin/login');}catch(error){notice(error.message);}});
$('#today').textContent=new Intl.DateTimeFormat('es-ES',{dateStyle:'full'}).format(new Date());
api('session').then(data=>{state.csrf=data.csrf;state.identityMode=data.identityMode;state.readOnly=data.readOnly===true;state.role=data.role;document.querySelector('[data-section=profile]').hidden=!data.identityMode;
  if(state.readOnly){document.querySelector('.brand small').textContent='Panel privado · Production';document.querySelector('.environment').textContent='● Production · consultas';document.querySelector('.demo-tag').textContent='ACCESO PRIVADO';document.querySelector('[data-section=drafts]').hidden=true;}
  else{document.querySelector('.brand small').textContent='Panel privado · staging';document.querySelector('.environment').textContent='● Entorno de pruebas';document.querySelector('.demo-tag').textContent='DATOS FICTICIOS';}
  if(data.role==='reader'){for(const section of ['owners','drafts']) document.querySelector(`[data-section=${section}]`).hidden=true;document.querySelector('.search-shell').hidden=true;}
  setSection('dashboard');}).catch(error=>{notice(error.message);});
