"""Create a bounded, local ASIC research snapshot. No contact fields."""
import csv, hashlib, io, json, os, pathlib, re, sqlite3, tempfile, datetime, urllib.request, argparse
from contextlib import closing

catalogue = "https://data.gov.au/data/api/3/action/package_show?id=asic-companies"
resource = "5c3914e6-413e-4a2c-b890-bf8efe3eabf2"

def refresh(limit):
    with urllib.request.urlopen(catalogue,timeout=30) as meta:
        item = next(x for x in json.load(meta)["result"]["resources"] if x["id"] == resource)
    url = item["url"]
    if not url.startswith("https://data.gov.au/data/dataset/7b8656f9-606d-4337-af29-66b89b2eeefb/resource/"+resource+"/download/company_"):
        raise ValueError("Unexpected ASIC source")
    published = datetime.datetime.fromisoformat(item["last_modified"]).replace(tzinfo=datetime.timezone.utc)
    if not datetime.timedelta(0) <= datetime.datetime.now(datetime.timezone.utc)-published <= datetime.timedelta(days=30):
        raise ValueError("Stale ASIC register")
    root = pathlib.Path(os.environ.get("ARCHIPELAGO_HOME",pathlib.Path.home()/".archipelago"))
    root.mkdir(exist_ok=True,parents=True,mode=0o700)
    rows = 0
    digest = hashlib.sha256()
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        dest = pathlib.Path(tmp)/"asic-research.db"
        with closing(sqlite3.connect(dest)) as db, urllib.request.urlopen(url,timeout=60) as response:
            db.executescript("CREATE TABLE companies(acn TEXT UNIQUE,name TEXT); CREATE TABLE snapshot(revision TEXT,published INTEGER,url TEXT,rows INTEGER)")
            reader = csv.reader(io.TextIOWrapper(response,encoding="utf-8-sig",newline=""),delimiter="\t",quoting=csv.QUOTE_NONE)
            header = next(reader)
            if [header[i] for i in (1,5,11)]!=["ACN","Status","Current Name Indicator"]:
                raise ValueError("Unexpected ASIC header")
            for fields in reader:
                if len(fields)!=15 or fields[5]!="REGD" or fields[11]!="Y" or not re.fullmatch(r"[0-9]{9}",fields[1]):
                    continue
                name=fields[0].strip()
                if not name or len(name)>250 or not name.isprintable():
                    continue
                if db.execute("INSERT OR IGNORE INTO companies VALUES(?,?)",(fields[1],name)).rowcount:
                    rows+=1
                    digest.update((fields[1]+name+"\n").encode())
                    if rows==limit:
                        break
            if rows!=limit:
                raise ValueError("Incomplete ASIC sample")
            db.execute("INSERT INTO snapshot VALUES(?,?,?,?)",(digest.hexdigest(),int(published.timestamp()*1000),url,rows))
            db.commit()
        dest.chmod(0o600)
        dest.replace(root/"asic-research.db")
    print(json.dumps(dict(source=url,rows=rows,revision=digest.hexdigest(),published=str(published))))

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--limit",type=int,default=100000)
    args=parser.parse_args()
    if not 1<=args.limit<=500000:
        parser.error("Choose 1 to 500000 records")
    refresh(args.limit)
