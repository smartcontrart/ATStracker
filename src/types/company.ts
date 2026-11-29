export interface CompetitorSummary {
  symbol: string;
  name: string;
  currency: string;
  price: number | null;
  changePct: number | null;
  marketCap: number | null;
  trailingPE: number | null;
  forwardPE: number | null;
}

export interface CompanyProfilePayload {
  symbol: string;
  name: string;
  currency: string;
  financialCurrency: string;
  currentPrice: number | null;
  sector: string | null;
  industry: string | null;
  country: string | null;
  website: string | null;
  employees: number | null;
  description: string | null;
  marketCap: number | null;
  enterpriseValue: number | null;
  revenue: number | null;
  revenueGrowthPct: number | null;
  profitMarginPct: number | null;
  trailingPE: number | null;
  forwardPE: number | null;
  dividendYieldPct: number | null;
  nextEarningsDate: string | null;
  nextEarningsDateEnd: string | null;
  // Trading & Risk Fundamentals
  analystRating: string | null;
  targetMeanPrice: number | null;
  analystCount: number | null;
  fiftyTwoWeekLow: number | null;
  fiftyTwoWeekHigh: number | null;
  totalCash: number | null;
  totalDebt: number | null;
  debtToEquityPct: number | null;
  freeCashflow: number | null;
  avgDailyVolume: number | null;
  avgDailyTurnover: number | null;
  beta: number | null;
  shortPercentOfFloatPct: number | null;
  shortRatio: number | null;
  competitors: CompetitorSummary[];
}
