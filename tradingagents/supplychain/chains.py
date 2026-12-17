"""Who each traded ticker depends on: suppliers, makers, customers, peers, and
the geopolitical themes that can break the chain.

These tickers are background information for the Supply Chain Analyst and the
daily chain scan. They are never traded. Foreign listings are fine here (Yahoo
serves Taiwan, Korea, Japan, Shenzhen, Hong Kong and Paris), since the chain's
stress often shows up there first.

Each member is (symbol, name as headlines write it, tier, region). The name is
what the headline search looks for, so it is the short everyday name.
"""

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Member:
    symbol: str
    name: str
    tier: str
    region: str


@dataclass(frozen=True)
class Chain:
    ticker: str
    benchmark: str                      # the sector ETF moves are measured against
    members: tuple[Member, ...]
    themes: tuple[str, ...] = field(default_factory=tuple)   # geopolitical / macro searches
    group: str = ""                     # sector for the per-sector cap; blank = the benchmark

    @property
    def sector(self) -> str:
        return self.group or self.benchmark

    @property
    def tiers(self) -> list[str]:
        seen = []
        for m in self.members:
            if m.tier not in seen:
                seen.append(m.tier)
        return seen


def _m(*rows) -> tuple[Member, ...]:
    return tuple(Member(*r) for r in rows)


# Shared building blocks for the chip chains.
_FOUNDRY = (
    ("TSM", "TSMC", "Foundry & packaging", "Taiwan"),
    ("2330.TW", "TSMC Taiwan listing", "Foundry & packaging", "Taiwan"),
    ("ASX", "ASE Technology", "Foundry & packaging", "Taiwan"),
    ("AMKR", "Amkor", "Foundry & packaging", "US"),
)
_EQUIPMENT = (
    ("ASML", "ASML", "Lithography & equipment", "Netherlands"),
    ("AMAT", "Applied Materials", "Lithography & equipment", "US"),
    ("LRCX", "Lam Research", "Lithography & equipment", "US"),
    ("KLAC", "KLA", "Lithography & equipment", "US"),
    ("8035.T", "Tokyo Electron", "Lithography & equipment", "Japan"),
    ("6857.T", "Advantest", "Lithography & equipment", "Japan"),
)
_MEMORY = (
    ("MU", "Micron", "Memory (HBM)", "US"),
    ("000660.KS", "SK Hynix", "Memory (HBM)", "Korea"),
    ("005930.KS", "Samsung Electronics", "Memory (HBM)", "Korea"),
)
_SERVERS = (
    ("SMCI", "Super Micro", "Servers & assembly", "US"),
    ("DELL", "Dell", "Servers & assembly", "US"),
    ("HPE", "Hewlett Packard Enterprise", "Servers & assembly", "US"),
    ("2317.TW", "Foxconn", "Servers & assembly", "Taiwan"),
    ("2382.TW", "Quanta Computer", "Servers & assembly", "Taiwan"),
    ("6669.TW", "Wiwynn", "Servers & assembly", "Taiwan"),
)
_NETWORK_POWER = (
    ("ANET", "Arista Networks", "Networking & optics", "US"),
    ("CRDO", "Credo", "Networking & optics", "US"),
    ("COHR", "Coherent", "Networking & optics", "US"),
    ("LITE", "Lumentum", "Networking & optics", "US"),
    ("VRT", "Vertiv", "Power & cooling", "US"),
    ("ETN", "Eaton", "Power & cooling", "US"),
)
_HYPERSCALERS = (
    ("MSFT", "Microsoft", "Customers", "US"),
    ("AMZN", "Amazon", "Customers", "US"),
    ("GOOGL", "Google", "Customers", "US"),
    ("META", "Meta", "Customers", "US"),
    ("ORCL", "Oracle", "Customers", "US"),
    ("CRWV", "CoreWeave", "Customers", "US"),
)
_CHIP_THEMES = (
    "Taiwan Strait tensions",
    "US chip export controls China",
    "China rare earth gallium germanium export curbs",
    "semiconductor tariffs",
    "AI data center capex spending",
    "HBM memory shortage",
)
_POWER = (
    ("VRT", "Vertiv", "Data-centre power", "US"),
    ("ETN", "Eaton", "Data-centre power", "US"),
    ("CEG", "Constellation Energy", "Data-centre power", "US"),
    ("GEV", "GE Vernova", "Data-centre power", "US"),
)

CHAINS: dict[str, Chain] = {
    "NVDA": Chain("NVDA", "SMH", _m(
        *_FOUNDRY, *_EQUIPMENT, *_MEMORY, *_SERVERS, *_NETWORK_POWER, *_HYPERSCALERS,
        ("AMD", "AMD", "Peers", "US"),
        ("AVGO", "Broadcom", "Peers", "US"),
    ), _CHIP_THEMES),
    "AMD": Chain("AMD", "SMH", _m(
        *_FOUNDRY, *_EQUIPMENT[:4], *_MEMORY, *_SERVERS[:4],
        ("MSFT", "Microsoft", "Customers", "US"),
        ("META", "Meta", "Customers", "US"),
        ("ORCL", "Oracle", "Customers", "US"),
        ("AMZN", "Amazon", "Customers", "US"),
        ("NVDA", "Nvidia", "Peers", "US"),
        ("INTC", "Intel", "Peers", "US"),
        ("ARM", "Arm Holdings", "Peers", "UK"),
    ), _CHIP_THEMES),
    "AVGO": Chain("AVGO", "SMH", _m(
        *_FOUNDRY, ("ASML", "ASML", "Lithography & equipment", "Netherlands"),
        ("AMAT", "Applied Materials", "Lithography & equipment", "US"),
        ("MU", "Micron", "Memory (HBM)", "US"),
        ("000660.KS", "SK Hynix", "Memory (HBM)", "Korea"),
        ("GOOGL", "Google", "Customers", "US"),
        ("META", "Meta", "Customers", "US"),
        ("AAPL", "Apple", "Customers", "US"),
        ("ORCL", "Oracle", "Customers", "US"),
        ("ANET", "Arista Networks", "Customers", "US"),
        ("MRVL", "Marvell", "Peers", "US"),
        ("NVDA", "Nvidia", "Peers", "US"),
        ("QCOM", "Qualcomm", "Peers", "US"),
        ("CSCO", "Cisco", "Peers", "US"),
    ), _CHIP_THEMES + ("Apple iPhone demand",)),
    "MSFT": Chain("MSFT", "XLK", _m(
        ("NVDA", "Nvidia", "AI chips", "US"),
        ("AMD", "AMD", "AI chips", "US"),
        ("AVGO", "Broadcom", "AI chips", "US"),
        ("TSM", "TSMC", "AI chips", "Taiwan"),
        ("ORCL", "Oracle", "Capacity partners", "US"),
        ("CRWV", "CoreWeave", "Capacity partners", "US"),
        ("NBIS", "Nebius", "Capacity partners", "Netherlands"),
        *_POWER,
        ("GOOGL", "Google", "Peers", "US"),
        ("AMZN", "Amazon", "Peers", "US"),
        ("CRM", "Salesforce", "Peers", "US"),
        ("HPQ", "HP Inc", "PC ecosystem", "US"),
        ("DELL", "Dell", "PC ecosystem", "US"),
        ("INTC", "Intel", "PC ecosystem", "US"),
    ), ("AI data center capex spending", "cloud spending slowdown", "OpenAI Microsoft",
        "EU antitrust Microsoft", "US chip export controls China", "power grid data center demand")),
    "AAPL": Chain("AAPL", "XLK", _m(
        ("2317.TW", "Foxconn", "Assembly", "Taiwan"),
        ("4938.TW", "Pegatron", "Assembly", "Taiwan"),
        ("002475.SZ", "Luxshare", "Assembly", "China"),
        ("TSM", "TSMC", "Chips", "Taiwan"),
        ("2330.TW", "TSMC Taiwan listing", "Chips", "Taiwan"),
        ("QCOM", "Qualcomm", "Chips", "US"),
        ("AVGO", "Broadcom", "Chips", "US"),
        ("SWKS", "Skyworks", "Chips", "US"),
        ("TXN", "Texas Instruments", "Chips", "US"),
        ("CRUS", "Cirrus Logic", "Chips", "US"),
        ("MU", "Micron", "Memory & display", "US"),
        ("000660.KS", "SK Hynix", "Memory & display", "Korea"),
        ("005930.KS", "Samsung Electronics", "Memory & display", "Korea"),
        ("LPL", "LG Display", "Memory & display", "Korea"),
        ("GLW", "Corning", "Memory & display", "US"),
        ("SONY", "Sony", "Memory & display", "Japan"),
        ("GOOGL", "Google", "Partners & rivals", "US"),
        ("1810.HK", "Xiaomi", "Partners & rivals", "China"),
    ), ("Apple iPhone China sales", "tariffs China smartphones", "Apple India manufacturing Foxconn",
        "App Store antitrust", "Google search deal Apple antitrust", "Taiwan Strait tensions")),
    "AMZN": Chain("AMZN", "XLY", _m(
        ("NVDA", "Nvidia", "AWS chips & network", "US"),
        ("MRVL", "Marvell", "AWS chips & network", "US"),
        ("TSM", "TSMC", "AWS chips & network", "Taiwan"),
        ("ANET", "Arista Networks", "AWS chips & network", "US"),
        *_POWER,
        ("UPS", "UPS", "Logistics", "US"),
        ("FDX", "FedEx", "Logistics", "US"),
        ("ZIM", "ZIM shipping", "Logistics", "Israel"),
        ("WMT", "Walmart", "Retail peers", "US"),
        ("COST", "Costco", "Retail peers", "US"),
        ("SHOP", "Shopify", "Retail peers", "Canada"),
        ("PDD", "Temu PDD", "Retail peers", "China"),
        ("BABA", "Alibaba", "Retail peers", "China"),
        ("MSFT", "Microsoft", "Cloud peers", "US"),
        ("GOOGL", "Google", "Cloud peers", "US"),
    ), ("US consumer spending", "tariffs China imports de minimis", "AI data center capex spending",
        "FTC antitrust Amazon", "container shipping rates", "warehouse labor strike")),
    "GOOGL": Chain("GOOGL", "XLC", _m(
        ("AVGO", "Broadcom", "TPU & chips", "US"),
        ("TSM", "TSMC", "TPU & chips", "Taiwan"),
        ("NVDA", "Nvidia", "TPU & chips", "US"),
        ("MU", "Micron", "TPU & chips", "US"),
        ("ANET", "Arista Networks", "Data-centre build", "US"),
        *_POWER,
        ("META", "Meta", "Ad market", "US"),
        ("AMZN", "Amazon", "Ad market", "US"),
        ("TTD", "The Trade Desk", "Ad market", "US"),
        ("AAPL", "Apple", "Distribution partners", "US"),
        ("005930.KS", "Samsung Electronics", "Distribution partners", "Korea"),
        ("MSFT", "Microsoft", "Cloud & AI rivals", "US"),
        ("ORCL", "Oracle", "Cloud & AI rivals", "US"),
    ), ("Google search antitrust remedy", "digital ad spending", "AI search competition",
        "AI data center capex spending", "EU digital markets act Google", "US chip export controls China")),
    "META": Chain("META", "XLC", _m(
        ("NVDA", "Nvidia", "AI chips", "US"),
        ("AVGO", "Broadcom", "AI chips", "US"),
        ("AMD", "AMD", "AI chips", "US"),
        ("TSM", "TSMC", "AI chips", "Taiwan"),
        ("ANET", "Arista Networks", "Data-centre build", "US"),
        *_POWER,
        ("GOOGL", "Google", "Ad market", "US"),
        ("SNAP", "Snap", "Ad market", "US"),
        ("PINS", "Pinterest", "Ad market", "US"),
        ("TTD", "The Trade Desk", "Ad market", "US"),
        ("RDDT", "Reddit", "Ad market", "US"),
        ("QCOM", "Qualcomm", "AR / VR hardware", "US"),
        ("EL.PA", "EssilorLuxottica", "AR / VR hardware", "France"),
    ), ("digital ad spending", "EU digital markets act Meta", "AI data center capex spending",
        "social media teen safety regulation", "TikTok ban", "US chip export controls China")),
    "TSLA": Chain("TSLA", "XLY", _m(
        ("6752.T", "Panasonic", "Batteries", "Japan"),
        ("373220.KS", "LG Energy Solution", "Batteries", "Korea"),
        ("300750.SZ", "CATL", "Batteries", "China"),
        ("ALB", "Albemarle", "Lithium", "US"),
        ("SQM", "SQM lithium", "Lithium", "Chile"),
        ("NVDA", "Nvidia", "Chips", "US"),
        ("TSM", "TSMC", "Chips", "Taiwan"),
        ("ON", "onsemi", "Chips", "US"),
        ("STM", "STMicroelectronics", "Chips", "Europe"),
        ("NXPI", "NXP", "Chips", "Netherlands"),
        ("1211.HK", "BYD", "EV rivals", "China"),
        ("XPEV", "XPeng", "EV rivals", "China"),
        ("LI", "Li Auto", "EV rivals", "China"),
        ("NIO", "NIO", "EV rivals", "China"),
        ("RIVN", "Rivian", "EV rivals", "US"),
        ("GM", "General Motors", "EV rivals", "US"),
        ("F", "Ford", "EV rivals", "US"),
        ("FLNC", "Fluence Energy", "Energy storage", "US"),
    ), ("EV tax credit", "China EV price war", "auto tariffs", "lithium prices",
        "robotaxi regulation", "China rare earth export curbs")),
    "JPM": Chain("JPM", "XLF", _m(
        ("BAC", "Bank of America", "Bank peers", "US"),
        ("C", "Citigroup", "Bank peers", "US"),
        ("WFC", "Wells Fargo", "Bank peers", "US"),
        ("GS", "Goldman Sachs", "Bank peers", "US"),
        ("MS", "Morgan Stanley", "Bank peers", "US"),
        ("KRE", "regional banks", "Credit & funding", "US"),
        ("HYG", "high-yield bonds", "Credit & funding", "US"),
        ("^TNX", "10-year Treasury yield", "Credit & funding", "US"),
        ("TLT", "long Treasuries", "Credit & funding", "US"),
        ("V", "Visa", "Payments", "US"),
        ("MA", "Mastercard", "Payments", "US"),
        ("AXP", "American Express", "Payments", "US"),
    ), ("Federal Reserve interest rates", "bank capital rules Basel", "credit card defaults",
        "commercial real estate loans", "recession risk", "bank stress test")),
    "LLY": Chain("LLY", "XLV", _m(
        ("NVO", "Novo Nordisk", "GLP-1 rivals", "Denmark"),
        ("AMGN", "Amgen", "GLP-1 rivals", "US"),
        ("PFE", "Pfizer", "GLP-1 rivals", "US"),
        ("VKTX", "Viking Therapeutics", "GLP-1 rivals", "US"),
        ("TMO", "Thermo Fisher", "Manufacturing & devices", "US"),
        ("DHR", "Danaher", "Manufacturing & devices", "US"),
        ("WST", "West Pharmaceutical", "Manufacturing & devices", "US"),
        ("BDX", "Becton Dickinson", "Manufacturing & devices", "US"),
        ("MCK", "McKesson", "Distribution", "US"),
        ("COR", "Cencora", "Distribution", "US"),
        ("CAH", "Cardinal Health", "Distribution", "US"),
        ("CVS", "CVS Health", "Payers & PBMs", "US"),
        ("UNH", "UnitedHealth", "Payers & PBMs", "US"),
        ("CI", "Cigna", "Payers & PBMs", "US"),
    ), ("GLP-1 Medicare drug pricing", "pharmaceutical tariffs", "FDA obesity drug approval",
        "compounded semaglutide tirzepatide", "drug price negotiation")),
    "XOM": Chain("XOM", "XLE", _m(
        ("CL=F", "WTI crude", "Oil & gas prices", "US"),
        ("BZ=F", "Brent crude", "Oil & gas prices", "Global"),
        ("NG=F", "natural gas", "Oil & gas prices", "US"),
        ("CVX", "Chevron", "Producer peers", "US"),
        ("COP", "ConocoPhillips", "Producer peers", "US"),
        ("SHEL", "Shell", "Producer peers", "UK"),
        ("BP", "BP", "Producer peers", "UK"),
        ("TTE", "TotalEnergies", "Producer peers", "France"),
        ("SLB", "SLB Schlumberger", "Oilfield services", "US"),
        ("HAL", "Halliburton", "Oilfield services", "US"),
        ("BKR", "Baker Hughes", "Oilfield services", "US"),
        ("VLO", "Valero", "Refiners", "US"),
        ("MPC", "Marathon Petroleum", "Refiners", "US"),
        ("PSX", "Phillips 66", "Refiners", "US"),
        ("FRO", "Frontline tankers", "Shipping", "Bermuda"),
        ("STNG", "Scorpio Tankers", "Shipping", "Monaco"),
    ), ("OPEC+ production", "Middle East oil supply", "Russia oil sanctions",
        "US crude inventories EIA", "Red Sea shipping attacks", "Strait of Hormuz")),
    "CAT": Chain("CAT", "XLI", _m(
        ("NUE", "Nucor", "Steel & components", "US"),
        ("STLD", "Steel Dynamics", "Steel & components", "US"),
        ("MT", "ArcelorMittal", "Steel & components", "Luxembourg"),
        ("CMI", "Cummins", "Steel & components", "US"),
        ("ALV", "Autoliv", "Steel & components", "Sweden"),
        ("FCX", "Freeport-McMoRan", "Mining customers", "US"),
        ("BHP", "BHP", "Mining customers", "Australia"),
        ("RIO", "Rio Tinto", "Mining customers", "UK"),
        ("VALE", "Vale", "Mining customers", "Brazil"),
        ("VMC", "Vulcan Materials", "Construction demand", "US"),
        ("MLM", "Martin Marietta", "Construction demand", "US"),
        ("URI", "United Rentals", "Construction demand", "US"),
        ("GEV", "GE Vernova", "Power generation", "US"),
        ("VRT", "Vertiv", "Power generation", "US"),
        ("DE", "Deere", "Peers", "US"),
        ("6301.T", "Komatsu", "Peers", "Japan"),
        ("VOLV-B.ST", "Volvo", "Peers", "Sweden"),
        ("HG=F", "copper", "Commodities", "Global"),
    ), ("US infrastructure spending", "China construction slowdown", "steel tariffs",
        "mining capex", "data center power generation demand", "ISM manufacturing PMI")),
    "PG": Chain("PG", "XLP", _m(
        ("DOW", "Dow", "Chemicals & packaging", "US"),
        ("LYB", "LyondellBasell", "Chemicals & packaging", "US"),
        ("IP", "International Paper", "Chemicals & packaging", "US"),
        ("SW", "Smurfit Westrock", "Chemicals & packaging", "Ireland"),
        ("AMCR", "Amcor", "Chemicals & packaging", "Switzerland"),
        ("CL=F", "WTI crude", "Input costs", "US"),
        ("ZC=F", "corn", "Input costs", "US"),
        ("WMT", "Walmart", "Retail customers", "US"),
        ("COST", "Costco", "Retail customers", "US"),
        ("TGT", "Target", "Retail customers", "US"),
        ("KR", "Kroger", "Retail customers", "US"),
        ("AMZN", "Amazon", "Retail customers", "US"),
        ("KMB", "Kimberly-Clark", "Peers", "US"),
        ("CL", "Colgate-Palmolive", "Peers", "US"),
        ("CHD", "Church & Dwight", "Peers", "US"),
        ("UL", "Unilever", "Peers", "UK"),
        ("DX-Y.NYB", "US dollar index", "FX", "Global"),
    ), ("US consumer spending", "consumer staples price increases", "pulp and resin prices",
        "strong dollar earnings", "private label market share", "China consumer demand")),
    "NEE": Chain("NEE", "XLU", _m(
        ("FSLR", "First Solar", "Solar & wind equipment", "US"),
        ("ENPH", "Enphase", "Solar & wind equipment", "US"),
        ("VWS.CO", "Vestas", "Solar & wind equipment", "Denmark"),
        ("GEV", "GE Vernova", "Solar & wind equipment", "US"),
        ("FLNC", "Fluence Energy", "Batteries & storage", "US"),
        ("TSLA", "Tesla", "Batteries & storage", "US"),
        ("NG=F", "natural gas", "Fuel & rates", "US"),
        ("^TNX", "10-year Treasury yield", "Fuel & rates", "US"),
        ("TLT", "long Treasuries", "Fuel & rates", "US"),
        ("DUK", "Duke Energy", "Utility peers", "US"),
        ("SO", "Southern Company", "Utility peers", "US"),
        ("D", "Dominion Energy", "Utility peers", "US"),
        ("CEG", "Constellation Energy", "Utility peers", "US"),
        ("VST", "Vistra", "Utility peers", "US"),
        ("MSFT", "Microsoft", "Power buyers", "US"),
        ("AMZN", "Amazon", "Power buyers", "US"),
    ), ("renewable energy tax credits", "Federal Reserve interest rates", "solar panel tariffs",
        "data center power demand", "Florida hurricane", "interconnection queue grid")),
    "FCX": Chain("FCX", "XLB", _m(
        ("HG=F", "copper", "Metal prices", "Global"),
        ("GC=F", "gold", "Metal prices", "Global"),
        ("SCCO", "Southern Copper", "Miner peers", "US"),
        ("BHP", "BHP", "Miner peers", "Australia"),
        ("RIO", "Rio Tinto", "Miner peers", "UK"),
        ("TECK", "Teck Resources", "Miner peers", "Canada"),
        ("2899.HK", "Zijin Mining", "Miner peers", "China"),
        ("CAT", "Caterpillar", "Equipment & inputs", "US"),
        ("CL=F", "WTI crude", "Equipment & inputs", "US"),
        ("ETN", "Eaton", "Copper demand", "US"),
        ("GEV", "GE Vernova", "Copper demand", "US"),
        ("PWR", "Quanta Services", "Copper demand", "US"),
        ("FXI", "China large caps", "Copper demand", "China"),
        ("ECH", "Chile", "Mine regions", "Chile"),
        ("EIDO", "Indonesia", "Mine regions", "Indonesia"),
        ("EPU", "Peru", "Mine regions", "Peru"),
    ), ("copper prices", "China property and stimulus", "Indonesia Grasberg mine",
        "copper tariffs", "Chile Peru mining strike", "grid and EV copper demand")),
    "PLD": Chain("PLD", "XLRE", _m(
        ("AMZN", "Amazon", "Tenants", "US"),
        ("HD", "Home Depot", "Tenants", "US"),
        ("FDX", "FedEx", "Tenants", "US"),
        ("UPS", "UPS", "Tenants", "US"),
        ("WMT", "Walmart", "Tenants", "US"),
        ("ZIM", "ZIM shipping", "Trade flows", "Israel"),
        ("MATX", "Matson", "Trade flows", "US"),
        ("^TNX", "10-year Treasury yield", "Rates & credit", "US"),
        ("TLT", "long Treasuries", "Rates & credit", "US"),
        ("LQD", "investment-grade bonds", "Rates & credit", "US"),
        ("REXR", "Rexford Industrial", "REIT peers", "US"),
        ("EGP", "EastGroup", "REIT peers", "US"),
        ("FR", "First Industrial", "REIT peers", "US"),
        ("STAG", "STAG Industrial", "REIT peers", "US"),
        ("EQIX", "Equinix", "Data-centre peers", "US"),
        ("DLR", "Digital Realty", "Data-centre peers", "US"),
    ), ("Federal Reserve interest rates", "warehouse vacancy rates", "tariffs imports ports",
        "e-commerce growth", "commercial real estate", "data center development")),
}


# Big tech moves as one trade: the AI / mega-cap names count as a single sector
# for the per-sector cap, whatever their benchmark ETF.
BIG_TECH = ("NVDA", "AMD", "AVGO", "MSFT", "AAPL", "AMZN", "GOOGL", "META")
for _t in BIG_TECH:
    CHAINS[_t] = Chain(CHAINS[_t].ticker, CHAINS[_t].benchmark, CHAINS[_t].members, CHAINS[_t].themes, group="BIG_TECH")


def chain_for(ticker: str) -> Chain | None:
    return CHAINS.get(str(ticker).upper())
