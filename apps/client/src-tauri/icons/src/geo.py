import math, json
SW1=0; LA2=1; SW2=1  # verified pixel-exact against the masked logo
# Eclipse geometry on the 512 grid of public/icon.svg
C=(256.0,256.0); R=162.0      # lit disc
D=(300.0,212.0); r=146.0      # shadow disc
dx,dy=D[0]-C[0],D[1]-C[1]; d=math.hypot(dx,dy)
a=(R*R-r*r+d*d)/(2*d); h=math.sqrt(R*R-a*a)
mx,my=C[0]+a*dx/d, C[1]+a*dy/d
P1=(mx+h*dy/d, my-h*dx/d); P2=(mx-h*dy/d, my+h*dx/d)
def crescent(s=1.0, cx=256, cy=256, tx=None, ty=None):
    """Crescent path scaled by s around the disc centre, placed at (tx,ty)."""
    tx = cx if tx is None else tx; ty = cy if ty is None else ty
    f=lambda p:((p[0]-cx)*s+tx,(p[1]-cy)*s+ty)
    p1,p2=f(P1),f(P2)
    # big arc of the lit disc (away from the shadow), then back along the shadow's edge
    return (f"M{p1[0]:.3f},{p1[1]:.3f} A{R*s:.3f},{R*s:.3f} 0 1,{SW1} {p2[0]:.3f},{p2[1]:.3f} "
            f"A{r*s:.3f},{r*s:.3f} 0 {LA2},{SW2} {p1[0]:.3f},{p1[1]:.3f} Z")
if __name__=="__main__":
    print(P1,P2); print(crescent())
