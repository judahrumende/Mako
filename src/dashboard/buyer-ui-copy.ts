const en={
  title:"Your order",language:"Language",download:"Download file",accept:"Accept delivery",correction:"Request a correction",
  defect:"Describe the defect in the agreed deliverable",submit:"Submit request",failed:"This order is unavailable or the request could not be completed. Check your link and try again.",
  downloaded:"Download started.",accepted:"Delivery acceptance recorded.",received:"Correction request received.",
  payment:"Payment",processing:"Processing",availability:"Availability",correctionLabel:"Correction",acceptance:"Delivery acceptance",support:"Support",
  total:"Total",outstanding:"Outstanding",stage:"Download stage",describe:"Describe correction",request:"Request correction",
  requested:"Correction requested.",check:"Check the correction request.",unavailable:"Stage unavailable.",
  serviceJob:"Service Job",attempt:"attempt",objective:"Objective",contractHash:"Accepted contract SHA-256",
  inputHash:"Accepted input SHA-256",requiredOutput:"Required output",deliveryDeadline:"Delivery deadline",
  noAgreedDeadline:"No deadline in accepted terms",turnaround:"Delivery within",afterPaymentAndInput:"hours after confirmed payment and approved input",
  artifactCheck:"Artifact check",verifiedArtifact:"Verified · SHA-256",notVerified:"Not verified",
  fileUnavailable:"File unavailable. Check your original link or contact the seller.",
  waiting:"Your file is available after payment verification and processing."
};
type Copy=typeof en;
const es:Copy={
  title:"Tu pedido",language:"Idioma",download:"Descargar archivo",accept:"Aceptar entrega",correction:"Solicitar una corrección",
  defect:"Describe el defecto del archivo acordado",submit:"Enviar solicitud",failed:"El pedido no está disponible o no se pudo completar la solicitud. Revisa el enlace e inténtalo de nuevo.",
  downloaded:"Descarga iniciada.",accepted:"Aceptación de entrega registrada.",received:"Solicitud de corrección recibida.",
  payment:"Pago",processing:"Procesamiento",availability:"Disponibilidad",correctionLabel:"Corrección",acceptance:"Aceptación de entrega",support:"Soporte",
  total:"Total",outstanding:"Pendiente",stage:"Descargar etapa",describe:"Describe la corrección",request:"Solicitar corrección",
  requested:"Corrección solicitada.",check:"Revisa la solicitud de corrección.",unavailable:"Etapa no disponible.",
  serviceJob:"Trabajo del servicio",attempt:"intento",objective:"Objetivo",contractHash:"SHA-256 del contrato aceptado",
  inputHash:"SHA-256 de la entrada aceptada",requiredOutput:"Salida requerida",deliveryDeadline:"Plazo de entrega",
  noAgreedDeadline:"Los términos aceptados no incluyen un plazo",turnaround:"Entrega en",afterPaymentAndInput:"horas tras confirmar el pago y aprobar la entrada",
  artifactCheck:"Verificación del archivo",verifiedArtifact:"Verificado · SHA-256",notVerified:"Sin verificar",
  fileUnavailable:"Archivo no disponible. Revisa el enlace original o contacta al vendedor.",
  waiting:"El archivo estará disponible después de verificar el pago y completar el procesamiento."
};
const fr:Copy={
  title:"Votre commande",language:"Langue",download:"Télécharger le fichier",accept:"Accepter la livraison",correction:"Demander une correction",
  defect:"Décrivez le défaut du fichier convenu",submit:"Envoyer la demande",failed:"La commande est indisponible ou la demande a échoué. Vérifiez le lien et réessayez.",
  downloaded:"Téléchargement démarré.",accepted:"Acceptation de la livraison enregistrée.",received:"Demande de correction reçue.",
  payment:"Paiement",processing:"Traitement",availability:"Disponibilité",correctionLabel:"Correction",acceptance:"Acceptation de la livraison",support:"Assistance",
  total:"Total",outstanding:"Restant",stage:"Télécharger l’étape",describe:"Décrivez la correction",request:"Demander une correction",
  requested:"Correction demandée.",check:"Vérifiez la demande de correction.",unavailable:"Étape indisponible.",
  serviceJob:"Tâche du service",attempt:"tentative",objective:"Objectif",contractHash:"SHA-256 du contrat accepté",
  inputHash:"SHA-256 de l’entrée acceptée",requiredOutput:"Sortie requise",deliveryDeadline:"Délai de livraison",
  noAgreedDeadline:"Aucun délai dans les conditions acceptées",turnaround:"Livraison sous",afterPaymentAndInput:"heures après confirmation du paiement et approbation des données",
  artifactCheck:"Vérification du fichier",verifiedArtifact:"Vérifié · SHA-256",notVerified:"Non vérifié",
  fileUnavailable:"Fichier indisponible. Vérifiez le lien initial ou contactez le vendeur.",
  waiting:"Le fichier sera disponible après vérification du paiement et traitement."
};
const pt:Copy={
  title:"O seu pedido",language:"Idioma",download:"Descarregar ficheiro",accept:"Aceitar entrega",correction:"Pedir uma correção",
  defect:"Descreva o defeito do ficheiro acordado",submit:"Enviar pedido",failed:"O pedido está indisponível ou não foi possível concluir a ação. Verifique o link e tente novamente.",
  downloaded:"Transferência iniciada.",accepted:"Aceitação da entrega registada.",received:"Pedido de correção recebido.",
  payment:"Pagamento",processing:"Processamento",availability:"Disponibilidade",correctionLabel:"Correção",acceptance:"Aceitação da entrega",support:"Suporte",
  total:"Total",outstanding:"Em falta",stage:"Descarregar etapa",describe:"Descreva a correção",request:"Pedir correção",
  requested:"Correção pedida.",check:"Verifique o pedido de correção.",unavailable:"Etapa indisponível.",
  serviceJob:"Tarefa do serviço",attempt:"tentativa",objective:"Objetivo",contractHash:"SHA-256 do contrato aceite",
  inputHash:"SHA-256 da entrada aceite",requiredOutput:"Saída necessária",deliveryDeadline:"Prazo de entrega",
  noAgreedDeadline:"Os termos aceites não incluem um prazo",turnaround:"Entrega em",afterPaymentAndInput:"horas após confirmação do pagamento e aprovação dos dados",
  artifactCheck:"Verificação do ficheiro",verifiedArtifact:"Verificado · SHA-256",notVerified:"Não verificado",
  fileUnavailable:"Ficheiro indisponível. Verifique o link original ou contacte o vendedor.",
  waiting:"O ficheiro estará disponível após a verificação do pagamento e o processamento."
};
const statuses={
  en:{settled:"Settled",reversed:"Reversed",outstanding:"Outstanding",unpaid:"Unpaid",review:"Under review",verified:"Verified",pending:"Pending",available:"Available",suspended:"Suspended",none:"None",requested:"Requested",released:"Released",accepted:"Accepted",open:"Open","no open request":"No open request",locked:"Locked",running:"Processing",held:"On hold",failed:"Under review",abandoned:"Retrying",needs_review:"Under review"},
  es:{settled:"Pagado",reversed:"Revertido",outstanding:"Pendiente",unpaid:"Sin pagar",review:"En revisión",verified:"Verificado",pending:"Pendiente",available:"Disponible",suspended:"Suspendido",none:"Ninguna",requested:"Solicitada",released:"Entregado",accepted:"Aceptada",open:"Abierta","no open request":"Sin solicitudes abiertas",locked:"Bloqueado",running:"Procesando",held:"En espera",failed:"En revisión",abandoned:"Reintentando",needs_review:"En revisión"},
  fr:{settled:"Réglé",reversed:"Annulé",outstanding:"Restant",unpaid:"Impayé",review:"En cours de vérification",verified:"Vérifié",pending:"En attente",available:"Disponible",suspended:"Suspendu",none:"Aucune",requested:"Demandée",released:"Livré",accepted:"Acceptée",open:"Ouverte","no open request":"Aucune demande ouverte",locked:"Verrouillé",running:"En cours",held:"En attente",failed:"À vérifier",abandoned:"Nouvelle tentative",needs_review:"À vérifier"},
  pt:{settled:"Pago",reversed:"Revertido",outstanding:"Em falta",unpaid:"Por pagar",review:"Em análise",verified:"Verificado",pending:"Pendente",available:"Disponível",suspended:"Suspenso",none:"Nenhuma",requested:"Pedida",released:"Entregue",accepted:"Aceite",open:"Aberta","no open request":"Sem pedidos abertos",locked:"Bloqueado",running:"A processar",held:"Em espera",failed:"Em análise",abandoned:"A tentar novamente",needs_review:"Em análise"}
};

export const buyerLanguageSelector=`<label class="buyer-language-choice">Language <select id="buyer-language">
  <option value="en" lang="en">English</option><option value="es" lang="es">Español</option>
  <option value="fr" lang="fr">Français</option><option value="pt" lang="pt">Português</option>
</select></label>`;

export const buyerLanguageScript=`
const words=${JSON.stringify({en,es,fr,pt})},statusWords=${JSON.stringify(statuses)};
const languageSelect=document.querySelector('#buyer-language');
let language=Object.hasOwn(words,navigator.language.slice(0,2).toLowerCase())?navigator.language.slice(0,2).toLowerCase():'en';
const t=()=>words[language];
const translateStatus=value=>statusWords[language][value]??value;
function applyLanguage(){
  document.documentElement.lang=language;
  document.title=t().title+' · Mako';
  languageSelect.value=language;
  languageSelect.parentElement.firstChild.textContent=t().language+' ';
  for(const el of document.querySelectorAll('[data-copy]'))el.textContent=t()[el.dataset.copy];
}
languageSelect.onchange=()=>{if(Object.hasOwn(words,languageSelect.value)){language=languageSelect.value;applyLanguage();if(typeof redraw==='function')redraw();}};
applyLanguage();
`;
