"""Calculate an optimistic daily ceiling. No network, provider or database access."""
import argparse
from fractions import Fraction
import json
from math import ceil

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("businesses", type=int)
parser.add_argument("--yield-rate", type=Fraction, default=Fraction(1),
                    help="New relevant Business matches divided by raw observations")
parser.add_argument("--daily-pages", type=int, default=4 * (86400 // 30),
                    help="Portfolio page allowance, default four pages every 30 seconds")
args = parser.parse_args()
if args.businesses < 1 or args.daily_pages < 0 or not 0 <= args.yield_rate <= 1:
    parser.error("Use positive businesses, nonnegative pages and yield from 0 through 1")
target = 100_000
per_page = 500 * args.yield_rate
required = ceil(target / per_page) if per_page else None
total = target * args.businesses
capacity = int(args.daily_pages * per_page)
print(json.dumps(dict(
    mode="planning only, full pages assumed", businesses=args.businesses,
    target_per_business=target, summed_target=total, yield_rate=float(args.yield_rate),
    pages_per_business_required=required, pages_available=args.daily_pages,
    pages_required=required * args.businesses if required else None,
    modeled_business_matches=capacity,
    minimum_summed_shortfall=max(0, total - capacity),
    businesses_supported_at_target=args.daily_pages // required if required else 0,
    portfolio_unique_buyers=None, paying_customers=None,
), indent=2))
