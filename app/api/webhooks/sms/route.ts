import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { addSuppression } from "@/lib/services/suppression";

function validTwilioSignature(url: string, params: Record<string,string>, signature: string, authToken: string) {
  let canonical=url;
  for(const key of Object.keys(params).sort())canonical+=key+params[key];
  const expected=createHmac("sha1",authToken).update(canonical).digest("base64");
  const left=Buffer.from(expected),right=Buffer.from(signature);
  return left.length===right.length&&timingSafeEqual(left,right);
}
const xml=(text:string)=>`<?xml version="1.0" encoding="UTF-8"?><Response><Message>${text}</Message></Response>`;
export async function POST(request:NextRequest){
  const url=new URL(request.url);const provider=url.searchParams.get("provider")??"twilio";const form=await request.formData();const params=Object.fromEntries(Array.from(form.entries()).map(([k,v])=>[k,String(v)]));
  if(provider==="twilio"){
    const token=process.env.TWILIO_AUTH_TOKEN;const signature=request.headers.get("x-twilio-signature")??"";
    if(!token||!validTwilioSignature(request.url,params,signature,token))return new NextResponse("Forbidden",{status:403});
    const body=(params.Body??"").trim().toUpperCase();const from=(params.From??"").replace(/[\s()-]/g,"");const messageId=params.MessageSid;
    if(/^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT)$/.test(body)){
      const contact=await prisma.contact.findFirst({where:{phone:from}});
      await addSuppression({contactId:contact?.id,phone:from,reason:"SMS_STOP",details:`Inbound Twilio STOP ${messageId??""}`});
      if(contact){await prisma.contact.update({where:{id:contact.id},data:{status:"SMS_STOPPED"}});await prisma.event.create({data:{type:"STOP",channel:"SMS",contactId:contact.id,metadata:{provider:"twilio",messageId}}});}
      return new NextResponse(xml("Vous ne recevrez plus de SMS. Pour reprendre contact, utilisez nos coordonnées de confidentialité."),{headers:{"Content-Type":"text/xml"}});
    }
    const recipient=messageId?await prisma.campaignRecipient.findFirst({where:{providerId:messageId},include:{contact:true}}):null;
    if(recipient){const status=(params.MessageStatus??"").toLowerCase();const map:Record<string,"DELIVERED"|"FAILED"|"SENT">={delivered:"DELIVERED",failed:"FAILED",undelivered:"FAILED",sent:"SENT"};const next=map[status];if(next){await prisma.campaignRecipient.update({where:{id:recipient.id},data:{status:next,errorCode:params.ErrorCode||null}});await prisma.event.create({data:{type:status==="delivered"?"DELIVERY":status==="failed"||status==="undelivered"?"REJECT":"SEND",channel:"SMS",campaignId:recipient.campaignId,contactId:recipient.contactId,metadata:{provider:"twilio",messageId,status,errorCode:params.ErrorCode}}});}}
    return new NextResponse(xml("Merci."),{headers:{"Content-Type":"text/xml"}});
  }
  if(provider==="brevo"){
    const key=process.env.BREVO_WEBHOOK_SECRET;const sig=request.headers.get("x-brevo-webhook-secret")??"";if(!key||sig!==key)return new NextResponse("Forbidden",{status:403});
    const type=(params.event??"").toUpperCase();const phone=(params.phoneNumber??"").replace(/[\s()-]/g,"");if(["STOP","UNSUBSCRIBE"].includes(type)){const c=await prisma.contact.findFirst({where:{phone}});await addSuppression({contactId:c?.id,phone,reason:"SMS_STOP",details:"Brevo inbound STOP"});if(c){await prisma.contact.update({where:{id:c.id},data:{status:"SMS_STOPPED"}});await prisma.event.create({data:{type:"STOP",channel:"SMS",contactId:c.id,metadata:{provider:"brevo"}}});}}
    return NextResponse.json({ok:true});
  }
  return NextResponse.json({error:"unknown_provider"},{status:400});
}
