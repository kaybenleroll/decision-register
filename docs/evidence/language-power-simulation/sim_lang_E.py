# Margin-definition comparison. python3 -I docs/evidence/language-power-simulation/sim_lang_E.py
import random, math, statistics as st
random.seed(20261129)
N=4000
# data (PARTIAL subagent-only lower bounds): pair totals I1 253778, I4 114020, I5 34697
tot=[math.log(x) for x in (161333+92445,114020,34697)]
lr=[math.log(161333/92445),math.log(53071/60949),math.log(30614/4083)]
print("data: sd ln(pair total) all3=%.2f, I1+I4=%.2f; sd ln(R/T) all3=%.2f, I1+I4=%.2f"%(st.stdev(tot),st.stdev(tot[:2]),st.stdev(lr),st.stdev(lr[:2])))
ORDER=['R','T','R','T','R']
def defs(R,T):
    n=len(R)
    a=sum(R)/sum(T)
    b=sum(r/t for r,t in zip(R,T))/n
    mR,mT=sum(R)/n,sum(T)/n
    c=((mR-mT)/((mR+mT)/2))
    # c as ratio-equivalent: relative diff over mean; threshold |c|>0.2
    d=st.median([r-t for r,t in zip(R,T)])/st.median([(r+t)/2 for r,t in zip(R,T)])
    return a,b,c,d
def rec_T(m,i):  # True => recommends TypeScript (TS cheaper by >20%)
    if i<2: return m>1.2
    return m>0.2   # relative diff (R-T)/avg > 20%
def run(n,gap,sb,s,disc):
    theta=math.log(1+gap)
    cnt=[0,0,0,0]
    for _ in range(N):
        R=[];T=[]
        for f in ORDER[:n]:
            base=math.exp(random.gauss(0,sb)) if sb else 1.0
            e=s/2**.5
            r=base*math.exp(theta/2+(random.gauss(0,e) if s else 0)+(-disc if f=='T' else 0))
            t=base*math.exp(-theta/2+(random.gauss(0,e) if s else 0)+(-disc if f=='R' else 0))
            R.append(r);T.append(t)
        for i,m in enumerate(defs(R,T)):
            if rec_T(m,i): cnt[i]+=1
    return [c/N for c in cnt]
names=["a raw-mean ratio","b mean paired ratio","c mean diff / mean","d median diff / median"]
scen=[("size only sb=0.57 s=0",0.57,0.0),("noise only sb=0 s=0.5",0.0,0.5),("moderate sb=0.57 s=0.5",0.57,0.5),("high sb=1.0 s=1.1",1.0,1.1)]
discs=[0.0,0.15,0.30]   # second implementer discount: cost x(1-disc), alternating R,T,R,T,R
gaps=[0,.1,.2,.3,.5]
for sn,sb,s in scen:
  for d in discs:
    print(f"\n== {sn}; second-implementer discount {d:.2f}; entries = P(recommend TypeScript); gap 0 = false recommendation; gap g = R costs (1+g)x T before discount")
    res={g:{n:run(n,g,sb,s,d) for n in range(1,6)} for g in gaps}
    for i,nm in enumerate(names):
        print(f" {nm}")
        print("   gap   "+"  ".join(f"n={n}" for n in range(1,6)))
        for g in gaps:
            print(f"   {int(g*100):3d}%  "+"  ".join(f"{res[g][n][i]:.2f}" for n in range(1,6)))
