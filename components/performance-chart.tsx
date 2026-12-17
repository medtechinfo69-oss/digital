"use client";

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const values = [
  ["18 nov.", 3100, 280], ["19 nov.", 3800, 320], ["20 nov.", 3500, 390], ["21 nov.", 4300, 360], ["22 nov.", 4100, 470],
  ["23 nov.", 5200, 510], ["24 nov.", 4800, 560], ["25 nov.", 5500, 590], ["26 nov.", 6000, 650], ["27 nov.", 5400, 620],
  ["28 nov.", 6800, 750], ["29 nov.", 6200, 790], ["30 nov.", 7300, 840], ["1 déc.", 6900, 810], ["2 déc.", 7600, 930],
  ["3 déc.", 7100, 890], ["4 déc.", 8200, 980], ["5 déc.", 7700, 1020], ["6 déc.", 9000, 1080], ["7 déc.", 8100, 1050],
  ["8 déc.", 8700, 1120], ["9 déc.", 7900, 1090], ["10 déc.", 9500, 1190], ["11 déc.", 8600, 1250], ["12 déc.", 9800, 1310],
  ["13 déc.", 9000, 1260], ["14 déc.", 10400, 1370], ["15 déc.", 9700, 1410], ["16 déc.", 10800, 1480], ["17 déc.", 10100, 1520],
].map(([day, sent, consents]) => ({ day, sent, consents }));

export function PerformanceChart() {
  return (
    <div className="h-[190px] w-full" aria-label="Graphique de démonstration des envois et consentements">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={values} margin={{ top: 8, right: 6, bottom: 0, left: -20 }}>
          <defs>
            <linearGradient id="sentFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#39856b" stopOpacity={0.18}/><stop offset="95%" stopColor="#39856b" stopOpacity={0}/></linearGradient>
          </defs>
          <CartesianGrid stroke="#e9eeea" strokeDasharray="3 5" vertical={false}/>
          <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fill: "#9aa59e", fontSize: 9 }} interval={4}/>
          <YAxis tickLine={false} axisLine={false} tick={{ fill: "#9aa59e", fontSize: 9 }} tickFormatter={(value: number) => `${value / 1000}k`} width={36}/>
          <Tooltip cursor={{ stroke: "#d6e2da", strokeDasharray: "3 3" }} contentStyle={{ border: "1px solid #e8ede9", borderRadius: 10, fontSize: 11, boxShadow: "0 8px 24px rgba(20,42,39,.08)" }} labelStyle={{ color: "#53645b", fontWeight: 600 }} formatter={(value, name) => [Number(value).toLocaleString("fr-FR"), name === "sent" ? "Envois délivrés" : "Consentements"]}/>
          <Area type="monotone" dataKey="sent" stroke="#39856b" strokeWidth={2.5} fill="url(#sentFill)" activeDot={{ r: 4, fill: "#39856b", stroke: "white", strokeWidth: 2 }}/>
          <Area type="monotone" dataKey="consents" stroke="#b4d9c1" strokeWidth={2} fill="transparent" activeDot={{ r: 3, fill: "#b4d9c1", stroke: "white", strokeWidth: 2 }}/>
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
