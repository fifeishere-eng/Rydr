import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Activity, Users, Bus } from "lucide-react";

const data = [
  { name: '06:00', riders: 400 },
  { name: '08:00', riders: 3000 },
  { name: '10:00', riders: 2000 },
  { name: '12:00', riders: 2780 },
  { name: '14:00', riders: 1890 },
  { name: '16:00', riders: 2390 },
  { name: '18:00', riders: 3490 },
];

export function AnalyticsView() {
  return (
    <div className="p-8 max-w-[1600px] mx-auto space-y-6 h-full flex flex-col">
      <div className="flex items-center justify-between mb-2">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Intelligence & Analytics</h1>
          <p className="text-sm text-zinc-400 mt-1">Ridership trends and system performance metrics.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="glass-panel p-6 rounded-xl flex flex-col items-center justify-center text-center h-32">
          <Users className="w-6 h-6 text-blue-500 mb-2" />
          <span className="text-2xl font-bold text-white">45.2K</span>
          <span className="text-sm text-zinc-400">Total Riders Today</span>
        </div>
        <div className="glass-panel p-6 rounded-xl flex flex-col items-center justify-center text-center h-32">
          <Activity className="w-6 h-6 text-emerald-500 mb-2" />
          <span className="text-2xl font-bold text-white">99.8%</span>
          <span className="text-sm text-zinc-400">On-Time Performance</span>
        </div>
        <div className="glass-panel p-6 rounded-xl flex flex-col items-center justify-center text-center h-32">
          <Bus className="w-6 h-6 text-amber-500 mb-2" />
          <span className="text-2xl font-bold text-white">1,248</span>
          <span className="text-sm text-zinc-400">Active Vehicles</span>
        </div>
      </div>

      <div className="glass-panel p-6 rounded-xl flex-1 min-h-[400px]">
        <h3 className="text-lg font-medium text-white mb-6">Daily Ridership Distribution</h3>
        <ResponsiveContainer width="100%" height="90%">
          <BarChart data={data}>
            <CartesianGrid strokeDasharray="3 3" stroke="#3f3f46" vertical={false} />
            <XAxis dataKey="name" stroke="#a1a1aa" fontSize={12} tickLine={false} axisLine={false} />
            <YAxis stroke="#a1a1aa" fontSize={12} tickLine={false} axisLine={false} />
            <Tooltip
              contentStyle={{ backgroundColor: '#18181b', borderColor: '#27272a', borderRadius: '8px' }}
              itemStyle={{ color: '#e4e4e7' }}
            />
            <Bar dataKey="riders" fill="#10b981" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
