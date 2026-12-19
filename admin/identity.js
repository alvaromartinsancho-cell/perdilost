const $ = selector => document.querySelector(selector);
function show(message) { const el=$('#message'); el.textContent=message; el.hidden=false; }
async function call(path, body, csrf) {
  const response=await fetch('/admin/api/identity/'+path,{
    method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',
    headers:body===undefined?{}:{'Content-Type':'application/json','X-Admin-CSRF':csrf||''},
    body:body===undefined?undefined:JSON.stringify(body)
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw Error(data.error||'No se pudo completar la operación.');
  return data;
}
const toggle=$('.show-password');
if(toggle) toggle.addEventListener('click',()=>{
  const input=$('#password'); const visible=input.type==='password';
  input.type=visible?'text':'password';toggle.textContent=visible?'Ocultar':'Mostrar';
  toggle.setAttribute('aria-pressed',String(visible));toggle.setAttribute('aria-label',visible?'Ocultar contraseña':'Mostrar contraseña');
});
if(document.body.dataset.page==='login') {
  $('#login-form').addEventListener('submit',async event=>{
    event.preventDefault();const button=event.currentTarget.querySelector('button[type=submit]');button.disabled=true;
    try { await call('login',{email:$('#email').value,password:$('#password').value});
      $('#password').value='';location.assign('/admin/mfa'); }
    catch(error){show(error.message);button.disabled=false;}
  });
}
if(document.body.dataset.page==='forgot') {
  $('#forgot-form').addEventListener('submit',async event=>{
    event.preventDefault();const button=event.currentTarget.querySelector('button[type=submit]');button.disabled=true;
    try {const result=await call('request-recovery',{email:$('#email').value});show(result.message);}
    catch(error){show(error.message);}finally{button.disabled=false;}
  });
}
if(document.body.dataset.page==='reset') {
  const fragment=new URLSearchParams(location.hash.slice(1));
  const flow=fragment.get('type');
  let token=['recovery','invite'].includes(flow)?fragment.get('access_token'):null;
  history.replaceState(null,'',location.pathname);
  if(!token || token.length>8192) {token=null;show('Enlace no válido o caducado. Solicita uno nuevo.');}
  else $('#reset-form').hidden=false;
  $('#reset-form').addEventListener('submit',async event=>{
    event.preventDefault();if(!token)return;
    if($('#password').value!==$('#confirm-password').value){show('Las contraseñas no coinciden.');return;}
    const button=event.currentTarget.querySelector('button[type=submit]');button.disabled=true;
    try{await call(flow==='invite'?'complete-invitation':'complete-recovery',{accessToken:token,password:$('#password').value});token=null;$('#password').value='';$('#confirm-password').value='';show('Contraseña guardada. Ya puedes entrar y configurar el segundo factor.');$('#reset-form').hidden=true;}
    catch(error){show(error.message);button.disabled=false;}
  });
}
if(document.body.dataset.page==='mfa') {
  let current=null,factorId=null;
  call('state').then(data=>{
    current=data;
    if(!data.pendingMfa){location.assign('/admin/');return;}
    const verified=data.factors.filter(f=>f.status==='verified');
    if(verified.length){factorId=verified[0].id;$('#mfa-intro').textContent='Escribe el código de tu aplicación de autenticación.';$('#mfa-form').hidden=false;
      if(verified.length>1){const select=$('#factor');for(const factor of verified)select.append(new Option(factor.friendlyName,factor.id));select.addEventListener('change',()=>{factorId=select.value;});$('#factor-choice').hidden=false;}}
    else {$('#mfa-intro').textContent='Configura tu segundo factor antes de acceder al panel.';$('#enroll').hidden=false;}
  }).catch(()=>location.assign('/admin/login'));
  $('#start-enroll').addEventListener('click',async()=>{
    $('#start-enroll').disabled=true;
    try{const data=await call('enroll',{},current.csrf);factorId=data.factorId;
      $('#mfa-qr').src='data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(data.qrCode)));
      $('#mfa-secret').textContent=data.secret;$('#enroll-result').hidden=false;$('#mfa-form').hidden=false;
      $('#start-enroll').hidden=true;
    }catch(error){show(error.message);$('#start-enroll').disabled=false;}
  });
  $('#mfa-form').addEventListener('submit',async event=>{
    event.preventDefault();const button=event.currentTarget.querySelector('button');button.disabled=true;
    try{const challenge=await call('challenge',{factorId},current.csrf);
      await call('verify',{factorId,challengeId:challenge.challengeId,code:$('#code').value},current.csrf);
      $('#code').value='';location.assign('/admin/');
    }catch(error){show(error.message);$('#code').value='';button.disabled=false;}
  });
  $('#cancel').addEventListener('click',async()=>{
    try{await call('logout',{},current.csrf);}finally{location.assign('/admin/login');}
  });
}
