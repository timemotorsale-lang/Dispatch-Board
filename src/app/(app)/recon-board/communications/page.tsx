import Link from "next/link";
import {notFound} from "next/navigation";
import {requireCurrentUser} from "@/server/auth/current-user";
import {canReadTmsReconBoard} from "@/server/tms-recon/read-service";
import {listReconUnmatched} from "@/server/tms-recon/communications/service";
import styles from "@/features/tms-recon/recon-board.module.css";

export default async function ReconCommunicationsPage(){
  const actor=await requireCurrentUser("/recon-board/communications");
  if(!await canReadTmsReconBoard(actor))notFound();
  let messages:Awaited<ReturnType<typeof listReconUnmatched>>;
  try{messages=await listReconUnmatched(actor);}catch(error){
    if(error instanceof Error&&error.message==="Unmatched message management authority required.")notFound();
    throw error;
  }
  return <main className={styles.workspace}><header className={styles.header}><div><h1>Unmatched communications</h1><span className={styles.meta}>{messages.length} recent messages</span></div><Link className={styles.button} href="/recon-board">Back to board</Link></header>
    {!messages.length&&<p>No unmatched messages.</p>}
    {messages.map(message=><article key={message.id} className={styles.details}><strong>{message.senderMasked} · {message.keyword??"Unmatched"}</strong><div className={styles.meta}>{new Date(message.receivedAt).toLocaleString("en-US",{timeZone:"America/Chicago"})}</div><p>{message.body}</p></article>)}
  </main>;
}
