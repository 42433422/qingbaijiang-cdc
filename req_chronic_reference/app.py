"""Local synthetic-data workbench, not a production admin portal."""
import json
import os
import math
import tempfile
from pathlib import Path
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st
from core import init,configure,sources,run_import,history,filtered,aggregate,rate_ratio,regional_rates,db,FIELDS,KINDS
from backup import Vault,key_from_env
from models import ALGORITHMS,train,association

st.set_page_config(page_title="慢病监测离线参考工作台",layout="wide")
st.title("慢病监测 · 离线参考工作台")
st.warning("仅限隔离环境、合成或已脱敏汇总数据。不是国省市、EHR/LIMS 在线连接证明。")
root=Path(os.environ.get("CDC_REFERENCE_HOME","./reference-work")).resolve()
root.mkdir(parents=True,exist_ok=True)
data=root/"data.sqlite"
init(data)
tabs=st.tabs(["数据接入","慢病统计与 GIS","数据挖掘","备份与恢复"])
with tabs[0]:
    st.subheader("外部系统数据源配置")
    with st.form("source"):
        sid=st.text_input("来源标识")
        kind=st.selectbox("来源系统",KINDS,format_func=lambda k:dict(zip(KINDS,["国家疾控","四川省疾控","成都市疾控","EHR","LIMS","其他系统"]))[k])
        filename=st.text_input("已授权的本地 CSV/JSON 汇总文件路径")
        fmt=st.selectbox("文件格式",["csv","json"])
        mapping=st.text_area("字段映射 JSON（标准字段 → 来源字段）",json.dumps({k:k for k in FIELDS},ensure_ascii=False))
        seconds=st.number_input("同步周期（秒）",min_value=60,value=3600,step=60)
        enabled=st.checkbox("启用定时导入",True)
        if st.form_submit_button("保存配置"):
            try:
                configure(data,sid,kind,filename,fmt,json.loads(mapping),seconds,enabled)
                st.success("已保存")
            except Exception as e:
                st.error(type(e).__name__)
    configured=sources(data)
    if configured:
        table=pd.DataFrame(configured)
        table["文件可读取"]=table.path.map(lambda p:Path(p).is_file() and os.access(p,os.R_OK))
        st.dataframe(table.drop(columns=["mapping","path"]),use_container_width=True)
        selected=st.selectbox("手动导入来源",table.id.tolist())
        if st.button("执行导入"):
            with st.spinner("读取、校验、入库、对账"):
                st.json(run_import(data,selected))
    else:
        st.info("尚无数据源")
    st.caption("定时导入由本地 scheduler.py 触发；最后一次状态是文件导入状态，不是远程 API 连接状态。")
    st.dataframe(pd.DataFrame(history(data)),use_container_width=True)

def select_rows(prefix):
    with db(data) as c:
        values=pd.read_sql_query("SELECT DISTINCT source,disease,factor,age_group,date FROM records",c)
    if values.empty:
        st.info("请先导入汇总数据")
        return None
    source=st.selectbox("来源（单选，避免跨平台重复汇总）",sorted(values.source.unique()),key=prefix+"src")
    values=values[values.source==source]
    disease=st.selectbox("病种",sorted(values.disease.unique()),key=prefix+"dis")
    values=values[values.disease==disease]
    factor=st.selectbox("危险因素",sorted(values.factor.unique()),key=prefix+"fac")
    ages=["全部"]+sorted(values.age_group.unique().tolist())
    age=st.selectbox("年龄组",ages,key=prefix+"age")
    dates=sorted(values.date.unique())
    start=st.selectbox("起始时间",dates,key=prefix+"start")
    end=st.selectbox("截止时间",dates,index=len(dates)-1,key=prefix+"end")
    if start>end:
        st.error("日期范围无效")
        return None
    rows=filtered(data,source,disease,factor,None if age=="全部" else age,start,end)
    return rows,source,disease,start,end

with tabs[1]:
    selected=select_rows("stat")
    if selected:
        rows,source,disease,start,end=selected
        if rows:
            st.caption("每十万汇总人口/人期病例数；跨时间汇总仅在分母定义一致、互斥时有效，不自动解释为年度发病率。")
            dimension=st.selectbox("统计维度",["date","area","age_group"])
            trend=pd.DataFrame(aggregate(rows,[dimension]))
            st.plotly_chart(px.line(trend,x=dimension,y="rate_per_100k",markers=True) if dimension=="date"
                            else px.bar(trend,x=dimension,y="rate_per_100k"),use_container_width=True)
            effects=pd.DataFrame(aggregate(rows,["exposure"]))
            st.plotly_chart(px.bar(effects,x="exposure",y="rate_per_100k"),use_container_width=True)
            rr=rate_ratio(rows)
            if rr:
                st.json(rr)
                st.caption("粗率比及近似 95% CI，不代表调整后因果效应。")
            st.download_button("导出统计结果 CSV",trend.to_csv(index=False).encode("utf-8-sig"),"statistics.csv")
            st.subheader("GIS 区域分级设色")
            threshold=st.number_input("高风险阈值（每十万）",min_value=0.,value=100.)
            geo=st.file_uploader("授权区域边界 GeoJSON（properties.area）",type=["geojson","json"])
            regional=pd.DataFrame(regional_rates(rows,threshold))
            st.dataframe(regional,use_container_width=True)
            if geo:
                try:
                    obj=json.load(geo)
                    keys={f["properties"]["area"] for f in obj["features"]}
                    if not set(regional.area)<=keys:
                        st.error("存在未匹配区域编码，不能声称 GIS 覆盖完整")
                    else:
                        fig=px.choropleth(regional,geojson=obj,locations="area",featureidkey="properties.area",
                                          color="rate_per_100k",hover_data=["high_risk","cases","population"])
                        fig.update_geos(fitbounds="locations",visible=False)
                        st.plotly_chart(fig,use_container_width=True)
                except Exception as e:
                    st.error(type(e).__name__)
            area=st.selectbox("区域下钻",regional.area.tolist())
            st.dataframe(pd.DataFrame([r for r in rows if r["area"]==area]),use_container_width=True)

with tabs[2]:
    selected=select_rows("model")
    if selected:
        rows,source,disease,start,end=selected
        algo=st.selectbox("算法",ALGORITHMS)
        window=st.slider("历史观察点数",3,12,3)
        iterations=st.slider("训练轮数 / 树数量（SVM 不适用）",5,100,30)
        if st.button("执行训练及时间外留出验证"):
            try:
                result,metrics=train(rows,algo,window,iterations)
                st.json(metrics)
                summary=result.groupby("date")[["observed","predicted"]].mean().reset_index()
                st.plotly_chart(px.line(summary,x="date",y=["observed","predicted"],markers=True),use_container_width=True)
                st.dataframe(result,use_container_width=True)
                st.download_button("导出留出预测",result.to_csv(index=False).encode("utf-8-sig"),"predictions.csv")
            except Exception as e:
                st.error(str(e) if isinstance(e,ValueError) else type(e).__name__)
        with db(data) as c:
            all_rows=[dict(r) for r in c.execute("SELECT * FROM records WHERE source=? AND disease=? AND date BETWEEN ? AND ?",(source,disease,start,end))]
        corr=association(all_rows)
        st.subheader("危险因素关联网络")
        if not corr.empty:
            names=list(corr.columns)
            pos={n:(math.cos(2*math.pi*i/len(names)),math.sin(2*math.pi*i/len(names))) for i,n in enumerate(names)}
            fig=go.Figure()
            for i,a in enumerate(names):
                for b in names[i+1:]:
                    value=corr.loc[a,b]
                    if pd.notna(value) and abs(value)>=.5:
                        x,y=pos[a]; xx,yy=pos[b]
                        fig.add_trace(go.Scatter(x=[x,xx],y=[y,yy],mode="lines",
                                                line={"width":1+4*abs(value)},name=f"{a} / {b}: {value:.2f}"))
            fig.add_trace(go.Scatter(x=[pos[n][0] for n in names],y=[pos[n][1] for n in names],
                                     mode="markers+text",text=names,textposition="top center",name="危险因素"))
            fig.update_xaxes(visible=False)
            fig.update_yaxes(visible=False)
            st.plotly_chart(fig,use_container_width=True)
            st.dataframe(corr)
        else:
            st.info("匹配的危险因素数据不足，不生成虚假关联网络。")
        st.caption("Spearman 相关：对同源、同病种、同区域/年龄/日期的粗率比计算；非因果关系。")

with tabs[3]:
    st.subheader("加密、备份计划与恢复演练")
    try:
        vault=Vault(root/"vault",key_from_env())
    except Exception as e:
        st.info("未配置有效 CDC_BACKUP_KEY；禁止无加密备份。")
        vault=None
    if vault:
        st.write({"algorithm":"AES-256-GCM","key_bits":256,"key_storage":"environment / external secret injection","storage":str(vault.root)})
        st.caption("仅加密备份制品；在线数据库透明加密及正式管理员权限需要宿主集成。")
        kind=st.selectbox("备份类型",["full","incremental","differential"])
        site=st.text_input("异地副本站点标识（可选）")
        replica=st.text_input("已挂载、授权的异地存储目录（可选）")
        if st.button("立即备份"):
            try:
                st.json(vault.backup(data,kind,site,replica or None))
            except Exception as e:
                st.error(type(e).__name__)
        with st.form("backup-plan"):
            pid=st.text_input("备份计划标识")
            period=st.selectbox("周期",["daily","weekly","monthly"])
            active=st.checkbox("启用计划",True)
            if st.form_submit_button("保存计划"):
                try:
                    if not pid.strip():
                        raise ValueError("plan id required")
                    vault.plan(pid,kind,period,active,site,replica)
                    st.success("已保存")
                except Exception as e:
                    st.error(type(e).__name__)
        st.caption("异地标签由运维填写，复制成功不等于地理位置独立已核实。")
        for table,label in (("plans","备份计划"),("jobs","执行记录 / 异地副本"),("drills","恢复演练记录")):
            st.write(label)
            st.dataframe(pd.DataFrame(vault.list(table)),use_container_width=True)
        ids=[j["id"] for j in vault.list("jobs") if j["status"]=="success"]
        if ids:
            bid=st.selectbox("恢复演练备份",ids)
            rto=st.number_input("RTO 目标（秒）",min_value=1,value=60)
            rpo=st.number_input("RPO 目标（秒）",min_value=1,value=86400)
            if st.button("执行隔离恢复演练"):
                target=Path(tempfile.mkdtemp(prefix="cdc-drill-",dir=root))/"restored.sqlite"
                st.json(vault.drill(bid,target,rto,rpo))
