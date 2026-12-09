"""Chronological holdout prediction using six actual algorithm implementations."""
import numpy as np
import pandas as pd
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import mean_absolute_error, mean_squared_error

ALGORITHMS=("CNN","RNN","SVM","随机森林","XGBoost","LightGBM")

def sequences(rows, window):
    if not 3<=window<=12:
        raise ValueError("window must be 3-12 observations")
    df=pd.DataFrame(rows)
    if df.empty:
        raise ValueError("no observations")
    df["rate"]=100000*df["cases"]/df["population"]
    X,y,metadata=[],[],[]
    for key,g in df.groupby(["area","age_group","exposure"],sort=True):
        g=g.sort_values("date")
        rate=g["rate"].to_numpy()
        for i in range(window,len(g)):
            X.append(rate[i-window:i])
            y.append(rate[i])
            metadata.append(dict(zip(("area","age_group","exposure"),key),date=g.iloc[i]["date"]))
    if not X:
        raise ValueError("insufficient longitudinal observations")
    return np.array(X,dtype=np.float32),np.array(y,dtype=np.float32),pd.DataFrame(metadata)

def train(rows, algorithm, window=3, iterations=30):
    if algorithm not in ALGORITHMS or not 5<=iterations<=100:
        raise ValueError("invalid model configuration")
    X,y,m=sequences(rows,window)
    dates=sorted(m.date.unique())
    if len(dates)<5:
        raise ValueError("at least five distinct target dates required")
    split=dates[max(1,int(.8*len(dates)))]
    test=m.date>=split
    if (~test).sum()<10 or test.sum()<3:
        raise ValueError("insufficient chronological training or holdout rows")
    scaler=StandardScaler().fit(X[~test])
    a,b=scaler.transform(X[~test]),scaler.transform(X[test])
    if algorithm=="SVM":
        from sklearn.svm import SVR
        model=SVR(C=10,epsilon=.1)
    elif algorithm=="随机森林":
        from sklearn.ensemble import RandomForestRegressor
        model=RandomForestRegressor(n_estimators=iterations,random_state=42,n_jobs=1)
    elif algorithm=="XGBoost":
        from xgboost import XGBRegressor
        model=XGBRegressor(n_estimators=iterations,max_depth=3,random_state=42,n_jobs=1)
    elif algorithm=="LightGBM":
        from lightgbm import LGBMRegressor
        model=LGBMRegressor(n_estimators=iterations,num_leaves=7,min_child_samples=2,
                           random_state=42,n_jobs=1,verbosity=-1)
    else:
        model=None
    if model is not None:
        model.fit(a,y[~test])
        predicted=model.predict(b)
    else:
        import torch
        from torch import nn
        torch.manual_seed(42)
        torch.set_num_threads(1)
        mean=float(y[~test].mean())
        scale=max(float(y[~test].std()),1e-6)
        if algorithm=="CNN":
            model=nn.Sequential(nn.Unflatten(1,(1,window)),nn.Conv1d(1,8,3,padding=1),
                                nn.ReLU(),nn.Flatten(),nn.Linear(8*window,1))
        else:
            class Regressor(nn.Module):
                def __init__(self):
                    super().__init__()
                    self.rnn=nn.RNN(1,12,batch_first=True)
                    self.out=nn.Linear(12,1)
                def forward(self,x):
                    states,_=self.rnn(x.unsqueeze(-1))
                    return self.out(states[:,-1])
            model=Regressor()
        optimizer=torch.optim.Adam(model.parameters(),lr=.01)
        x=torch.tensor(a,dtype=torch.float32)
        target=torch.tensor((y[~test]-mean)/scale,dtype=torch.float32)
        for _ in range(iterations):
            optimizer.zero_grad()
            loss=nn.functional.mse_loss(model(x).squeeze(-1),target)
            loss.backward()
            optimizer.step()
        with torch.no_grad():
            predicted=model(torch.tensor(b,dtype=torch.float32)).squeeze(-1).numpy()*scale+mean
    predicted=np.maximum(predicted,0)
    if not np.isfinite(predicted).all():
        raise ValueError("non-finite predictions")
    result=m[test].copy()
    result["observed"]=y[test]
    result["predicted"]=predicted
    metrics={"train":int((~test).sum()),"test":int(test.sum()),"holdout_start":split,
             "mae":float(mean_absolute_error(y[test],predicted)),
             "rmse":float(np.sqrt(mean_squared_error(y[test],predicted)))}
    return result,metrics

def association(rows):
    """Correlation of crude exposure rate ratios across matched strata and factors."""
    df=pd.DataFrame(rows)
    if df.empty:
        return pd.DataFrame()
    idx=["date","area","age_group","factor"]
    df=df.pivot_table(index=idx,columns="exposure",values=["cases","population"],aggfunc="sum")
    if not {"yes","no"}<=set(df.columns.get_level_values(1)):
        return pd.DataFrame()
    rr=(df["cases"]["yes"]/df["population"]["yes"])/(df["cases"]["no"]/df["population"]["no"])
    rr=rr.replace([np.inf,-np.inf],np.nan).dropna()
    return rr.unstack("factor").corr(method="spearman",min_periods=5)
